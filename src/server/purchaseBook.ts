import type { Db, StoreLocation } from './db.js';
import { AppError, round2, todayISO } from './validators.js';
import { adjustStock, logAudit, nextSeq, withTx } from './workflow.js';

/**
 * Purchase book: purchase returns (debit notes against a bill), supplier payments and the supplier ledger.
 *
 *  Ledger (from our side, Cr. = we owe the supplier):
 *    Purchase bill        → Cr. net payable
 *    Paid at purchase     → Dr. same amount (bills not on CREDIT are settled on the spot)
 *    Purchase return (DN) → Dr. debit note value
 *    Payment              → Dr. amount paid
 */

export const PAYMENT_MODES = ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'CARD'] as const;

export function migratePurchaseBook(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      entry_id INTEGER NOT NULL REFERENCES purchase_entries(id),
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      invoice_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      taxable_amount REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS purchase_return_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_id INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
      entry_line_id INTEGER NOT NULL REFERENCES purchase_entry_lines(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      store TEXT NOT NULL,
      qty REAL NOT NULL CHECK (qty > 0),
      rate REAL NOT NULL,
      taxable REAL NOT NULL,
      gst_rate REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS supplier_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      entry_id INTEGER REFERENCES purchase_entries(id),
      amount REAL NOT NULL CHECK (amount > 0),
      mode TEXT NOT NULL,
      reference TEXT,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_pr_entry ON purchase_returns(entry_id);
    CREATE INDEX IF NOT EXISTS idx_sp_vendor ON supplier_payments(vendor_id);
  `);
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const clean = (s?: string | null) => (s ?? '').trim() || null;

/** Does this bill have a purchase return? (A bill with returns cannot be edited.) */
export function entryReturnNumber(db: Db, entryId: number): string | null {
  const r = db.prepare(`SELECT number FROM purchase_returns WHERE entry_id = ? ORDER BY id LIMIT 1`).get(entryId) as any;
  return r?.number ?? null;
}

// ---------------------------------------------------------------------------
// Purchase return
// ---------------------------------------------------------------------------

/** A bill's lines with how much can still be returned, and where that item is in stock. */
export function returnableLines(db: Db, entryId: number) {
  const e = db.prepare(
    `SELECT e.id, e.number, e.date, e.invoice_no, e.invoice_date, e.invoice_type, e.receipt_status, e.net_payable, e.vendor_id,
            v.name AS vendor_name, v.gstin AS vendor_gstin
     FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.id = ?`,
  ).get(entryId) as any;
  if (!e) throw new AppError(404, 'NOT_FOUND', 'Purchase bill not found.');
  const lines = db.prepare(
    `SELECT l.id, l.line_no, l.product_id, l.description, l.unit, l.qty, l.rate, l.taxable, l.gst_rate, l.cgst, l.sgst, l.igst,
            p.sku, p.name AS product_name,
            COALESCE((SELECT SUM(rl.qty) FROM purchase_return_lines rl WHERE rl.entry_line_id = l.id), 0) AS returned_qty
     FROM purchase_entry_lines l JOIN products p ON p.id = l.product_id WHERE l.entry_id = ? ORDER BY l.line_no`,
  ).all(entryId) as any[];
  const stores = db.prepare(`SELECT store, qty FROM stock_balances WHERE product_id = ? AND qty > 0 AND store <> 'RECEIVING' ORDER BY qty DESC`);
  for (const l of lines) {
    l.returnable_qty = round2(l.qty - l.returned_qty);
    l.net_rate = l.qty ? round2(l.taxable / l.qty) : 0; // rate after discount – what the return is valued at
    l.stores = stores.all(l.product_id);
  }
  return { ...e, lines };
}

export type PurchaseReturnInput = {
  entry_id: number;
  date?: string;
  reason: string;
  notes?: string;
  lines: Array<{ entry_line_id: number; qty: number; store: StoreLocation }>;
};

export function createPurchaseReturn(db: Db, input: PurchaseReturnInput) {
  return withTx(db, () => {
    const e = db.prepare(`SELECT e.*, v.name AS vendor_name FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.id = ?`).get(input.entry_id) as any;
    if (!e) throw new AppError(404, 'NOT_FOUND', 'Purchase bill not found.');
    if (e.receipt_status === 'PENDING') {
      throw new AppError(422, 'GOODS_NOT_RECEIVED', `The goods of ${e.number} are not received yet. Receive them first (Receiving goods), then make the return.`);
    }
    const date = input.date || todayISO();
    if (!isDate(date)) throw new AppError(400, 'INVALID_DATE', 'Enter a valid return date.');
    if (date > todayISO()) throw new AppError(400, 'FUTURE_DATE', 'Return date cannot be in the future.');
    if (date < e.date) throw new AppError(400, 'DATE_BEFORE_BILL', `Return date cannot be before the bill date (${e.date}).`);
    const reason = (input.reason ?? '').trim();
    if (reason.length < 2) throw new AppError(400, 'REASON_REQUIRED', 'Enter the reason for the return.');
    const wanted = input.lines.filter((l) => l.qty > 0);
    if (!wanted.length) throw new AppError(400, 'NO_ITEMS', 'Enter the quantity to return for at least one item.');

    const info = returnableLines(db, e.id);
    const number = nextSeq(db, 'purchase_returns', 'DN');
    const calc = wanted.map((w) => {
      const l = info.lines.find((x: any) => x.id === w.entry_line_id);
      if (!l) throw new AppError(400, 'INVALID_LINE', 'An item is not on this bill.');
      if (w.qty > l.returnable_qty + 1e-9) {
        throw new AppError(422, 'TOO_MUCH', `${l.product_name}: only ${l.returnable_qty} ${l.unit || ''} can be returned (bought ${l.qty}, already returned ${l.returned_qty}).`);
      }
      // Value the return exactly like the bill line (after discount), pro-rata
      const f = w.qty / l.qty;
      const taxable = round2(l.taxable * f);
      const cgst = round2(l.cgst * f);
      const sgst = round2(l.sgst * f);
      const igst = round2(l.igst * f);
      return { w, l, taxable, cgst, sgst, igst, total: round2(taxable + cgst + sgst + igst) };
    });
    const t = calc.reduce((a, c) => ({ taxable: a.taxable + c.taxable, cgst: a.cgst + c.cgst, sgst: a.sgst + c.sgst, igst: a.igst + c.igst }), { taxable: 0, cgst: 0, sgst: 0, igst: 0 });
    const total = round2(t.taxable + t.cgst + t.sgst + t.igst);

    const r = db.prepare(
      `INSERT INTO purchase_returns (number, date, entry_id, vendor_id, invoice_type, reason, taxable_amount, cgst, sgst, igst, total, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(number, date, e.id, e.vendor_id, e.invoice_type, reason, round2(t.taxable), round2(t.cgst), round2(t.sgst), round2(t.igst), total, clean(input.notes), null);
    const id = Number(r.lastInsertRowid);
    const ins = db.prepare(
      `INSERT INTO purchase_return_lines (return_id, entry_line_id, product_id, store, qty, rate, taxable, gst_rate, cgst, sgst, igst, total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of calc) {
      ins.run(id, c.l.id, c.l.product_id, c.w.store, c.w.qty, c.l.net_rate, c.taxable, c.l.gst_rate, c.cgst, c.sgst, c.igst, c.total);
      adjustStock(db, {
        productId: c.l.product_id, store: c.w.store, delta: -c.w.qty, movementType: 'PURCHASE_RETURN',
        refType: 'purchase_return', refId: id, refNumber: number, notes: `Returned to ${e.vendor_name} against ${e.number} – ${reason}`,
      });
    }
    logAudit(db, 'PURCHASE', 'CREATE_PURCHASE_RETURN', 'purchase_return', id, `Purchase return ${number} to ${e.vendor_name} against ${e.number} – ₹${total}.`);
    return getPurchaseReturn(db, id);
  });
}

export function getPurchaseReturn(db: Db, id: number) {
  const r = db.prepare(
    `SELECT r.*, e.number AS entry_number, e.invoice_no, e.invoice_date, v.code AS vendor_code, v.name AS vendor_name, v.gstin AS vendor_gstin,
            v.address AS vendor_address, v.state_code AS vendor_state_code
     FROM purchase_returns r JOIN purchase_entries e ON e.id = r.entry_id JOIN vendors v ON v.id = r.vendor_id WHERE r.id = ?`,
  ).get(id) as any;
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Credit note not found.');
  r.lines = db.prepare(
    `SELECT rl.*, p.sku, p.name AS product_name, p.unit, COALESCE(NULLIF(p.hsn_code, ''), '') AS hsn_code
     FROM purchase_return_lines rl JOIN products p ON p.id = rl.product_id WHERE rl.return_id = ? ORDER BY rl.id`,
  ).all(id);
  return r;
}

export function listPurchaseReturns(db: Db) {
  return db.prepare(
    `SELECT r.id, r.number, r.date, r.reason, r.total, r.taxable_amount, e.number AS entry_number, e.invoice_no, v.name AS vendor_name,
            (SELECT COUNT(*) FROM purchase_return_lines rl WHERE rl.return_id = r.id) AS items
     FROM purchase_returns r JOIN purchase_entries e ON e.id = r.entry_id JOIN vendors v ON v.id = r.vendor_id ORDER BY r.id DESC`,
  ).all();
}

// ---------------------------------------------------------------------------
// Supplier payments
// ---------------------------------------------------------------------------

export type SupplierPaymentInput = {
  vendor_id: number;
  date?: string;
  amount: number;
  mode: (typeof PAYMENT_MODES)[number];
  reference?: string;
  entry_id?: number | null;
  notes?: string;
};

export function createSupplierPayment(db: Db, input: SupplierPaymentInput) {
  return withTx(db, () => {
    const v = db.prepare(`SELECT id, name FROM vendors WHERE id = ?`).get(input.vendor_id) as any;
    if (!v) throw new AppError(400, 'INVALID_VENDOR', 'Select the supplier.');
    const date = input.date || todayISO();
    if (!isDate(date)) throw new AppError(400, 'INVALID_DATE', 'Enter a valid payment date.');
    if (date > todayISO()) throw new AppError(400, 'FUTURE_DATE', 'Payment date cannot be in the future.');
    const amount = round2(input.amount);
    if (!(amount > 0)) throw new AppError(400, 'INVALID_AMOUNT', 'Enter the amount paid.');
    if (input.mode !== 'CASH' && !clean(input.reference)) {
      throw new AppError(400, 'REFERENCE_REQUIRED', 'Enter the reference (UTR / cheque no. / transaction id) for this payment.');
    }
    if (input.entry_id != null) {
      const bill = billDues(db, v.id).find((b) => b.id === input.entry_id);
      if (!bill) throw new AppError(400, 'INVALID_BILL', 'That bill is not a credit bill of this supplier.');
      if (amount > bill.due + 0.005) throw new AppError(422, 'MORE_THAN_DUE', `${bill.number} has only ₹${bill.due.toFixed(2)} due. Pay that, or record the payment "on account".`);
    }
    const number = nextSeq(db, 'supplier_payments', 'PAY');
    const r = db.prepare(
      `INSERT INTO supplier_payments (number, date, vendor_id, entry_id, amount, mode, reference, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(number, date, v.id, input.entry_id ?? null, amount, input.mode, clean(input.reference), clean(input.notes));
    const id = Number(r.lastInsertRowid);
    logAudit(db, 'PURCHASE', 'SUPPLIER_PAYMENT', 'supplier_payment', id, `Payment ${number} of ₹${amount} to ${v.name} (${input.mode}).`);
    return db.prepare(`SELECT * FROM supplier_payments WHERE id = ?`).get(id);
  });
}

// ---------------------------------------------------------------------------
// Bill-wise dues and the ledger
// ---------------------------------------------------------------------------

/**
 * Credit bills of one supplier with what is still due.
 * due = net payable − returns on the bill − payments against the bill − on-account money (used oldest bill first).
 */
export function billDues(db: Db, vendorId: number) {
  const bills = db.prepare(
    `SELECT e.id, e.number, e.date, e.invoice_no, e.net_payable,
            COALESCE((SELECT SUM(total) FROM purchase_returns r WHERE r.entry_id = e.id), 0) AS returned,
            COALESCE((SELECT SUM(amount) FROM supplier_payments p WHERE p.entry_id = e.id), 0) AS paid
     FROM purchase_entries e WHERE e.vendor_id = ? AND e.payment_mode = 'CREDIT' ORDER BY e.date, e.id`,
  ).all(vendorId) as any[];
  // Money not tied to a bill: on-account payments + returns made on cash bills (supplier owes us that)
  let pool = (db.prepare(`SELECT COALESCE(SUM(amount), 0) AS n FROM supplier_payments WHERE vendor_id = ? AND entry_id IS NULL`).get(vendorId) as any).n
    + (db.prepare(
      `SELECT COALESCE(SUM(r.total), 0) AS n FROM purchase_returns r JOIN purchase_entries e ON e.id = r.entry_id
       WHERE r.vendor_id = ? AND e.payment_mode <> 'CREDIT'`,
    ).get(vendorId) as any).n;
  // A bill paid/returned beyond its value adds the extra to the pool too
  for (const b of bills) {
    const own = b.net_payable - b.returned - b.paid;
    if (own < 0) { pool += -own; b.due = 0; } else b.due = own;
  }
  for (const b of bills) {
    const use = Math.min(pool, b.due);
    b.adjusted = round2(use);
    b.due = round2(b.due - use);
    pool -= use;
    b.status = b.due <= 0.005 ? 'PAID' : b.due < round2(b.net_payable - b.returned) - 0.005 ? 'PART_PAID' : 'UNPAID';
    b.returned = round2(b.returned);
    b.paid = round2(b.paid);
  }
  return bills as Array<{ id: number; number: string; date: string; invoice_no: string; net_payable: number; returned: number; paid: number; adjusted: number; due: number; status: string }>;
}

type LedgerRow = { date: string; seq: number; type: string; number: string; ref_id: number; particulars: string; debit: number; credit: number };

function ledgerRows(db: Db, vendorId: number): LedgerRow[] {
  const rows: LedgerRow[] = [];
  const bills = db.prepare(`SELECT id, number, date, invoice_no, payment_mode, net_payable FROM purchase_entries WHERE vendor_id = ?`).all(vendorId) as any[];
  for (const b of bills) {
    rows.push({ date: b.date, seq: 1, type: 'BILL', number: b.number, ref_id: b.id, particulars: `Purchase bill ${b.invoice_no}`, debit: 0, credit: round2(b.net_payable) });
    if (b.payment_mode !== 'CREDIT') {
      rows.push({ date: b.date, seq: 2, type: 'PAID_AT_PURCHASE', number: b.number, ref_id: b.id, particulars: `Paid at purchase (${b.payment_mode.replace(/_/g, ' ').toLowerCase()})`, debit: round2(b.net_payable), credit: 0 });
    }
  }
  const rets = db.prepare(
    `SELECT r.id, r.number, r.date, r.total, r.reason, e.number AS entry_number FROM purchase_returns r JOIN purchase_entries e ON e.id = r.entry_id WHERE r.vendor_id = ?`,
  ).all(vendorId) as any[];
  for (const r of rets) rows.push({ date: r.date, seq: 3, type: 'RETURN', number: r.number, ref_id: r.id, particulars: `Credit note (goods returned) against ${r.entry_number} – ${r.reason}`, debit: round2(r.total), credit: 0 });
  const pays = db.prepare(
    `SELECT p.id, p.number, p.date, p.amount, p.mode, p.reference, e.number AS entry_number FROM supplier_payments p LEFT JOIN purchase_entries e ON e.id = p.entry_id WHERE p.vendor_id = ?`,
  ).all(vendorId) as any[];
  for (const p of pays) {
    rows.push({
      date: p.date, seq: 4, type: 'PAYMENT', number: p.number, ref_id: p.id,
      particulars: `Payment – ${p.mode.replace(/_/g, ' ').toLowerCase()}${p.reference ? ` (${p.reference})` : ''}${p.entry_number ? ` against ${p.entry_number}` : ' on account'}`,
      debit: round2(p.amount), credit: 0,
    });
  }
  return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq || a.ref_id - b.ref_id));
}

/** Balance we owe the supplier (Cr. positive). */
export function supplierBalance(db: Db, vendorId: number): number {
  return round2(ledgerRows(db, vendorId).reduce((s, r) => s + r.credit - r.debit, 0));
}

export function supplierLedger(db: Db, vendorId: number, from?: string, to?: string) {
  const vendor = db.prepare(`SELECT id, code, name, gstin, state_code, address, phone, email, payment_terms FROM vendors WHERE id = ?`).get(vendorId) as any;
  if (!vendor) throw new AppError(404, 'NOT_FOUND', 'Supplier not found.');
  if (from && !isDate(from)) throw new AppError(400, 'INVALID_DATE', 'Enter a valid "from" date.');
  if (to && !isDate(to)) throw new AppError(400, 'INVALID_DATE', 'Enter a valid "to" date.');
  if (from && to && from > to) throw new AppError(400, 'INVALID_RANGE', '"From" date is after the "to" date.');
  const all = ledgerRows(db, vendorId);
  let opening = 0;
  const rows: Array<LedgerRow & { balance: number }> = [];
  let bal = 0;
  for (const r of all) {
    if (from && r.date < from) { opening += r.credit - r.debit; continue; }
    if (to && r.date > to) continue;
    if (rows.length === 0) bal = opening;
    bal += r.credit - r.debit;
    rows.push({ ...r, balance: round2(bal) });
  }
  opening = round2(opening);
  const totalDebit = round2(rows.reduce((s, r) => s + r.debit, 0));
  const totalCredit = round2(rows.reduce((s, r) => s + r.credit, 0));
  return {
    vendor, from: from || null, to: to || null,
    opening, total_debit: totalDebit, total_credit: totalCredit, closing: round2(opening + totalCredit - totalDebit),
    rows, bills: billDues(db, vendorId),
  };
}

/** Every supplier with purchases, returns, payments and what we owe. */
export function supplierSummary(db: Db) {
  const vendors = db.prepare(`SELECT id, code, name, gstin, status FROM vendors ORDER BY name`).all() as any[];
  return vendors.map((v) => {
    const rows = ledgerRows(db, v.id);
    const purchases = round2(rows.filter((r) => r.type === 'BILL').reduce((s, r) => s + r.credit, 0));
    const returns = round2(rows.filter((r) => r.type === 'RETURN').reduce((s, r) => s + r.debit, 0));
    const paid = round2(rows.filter((r) => r.type === 'PAYMENT' || r.type === 'PAID_AT_PURCHASE').reduce((s, r) => s + r.debit, 0));
    const balance = round2(purchases - returns - paid);
    const dues = billDues(db, v.id);
    return {
      ...v, purchases, returns, paid, balance,
      open_bills: dues.filter((b) => b.due > 0).length,
      last_date: rows.length ? rows[rows.length - 1].date : null,
    };
  });
}

/** Bills list with payment status for the Purchase Bill screen. */
export function billsWithStatus(db: Db) {
  const list = db.prepare(
    `SELECT e.id, e.number, e.date, e.invoice_no, e.invoice_date, e.payment_mode, e.net_payable, e.receipt_status, e.vendor_id,
            v.name AS vendor_name, po.number AS po_number,
            COALESCE((SELECT SUM(total) FROM purchase_returns r WHERE r.entry_id = e.id), 0) AS returned
     FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id LEFT JOIN purchase_orders po ON po.id = e.po_id ORDER BY e.id DESC`,
  ).all() as any[];
  const dueCache = new Map<number, Map<number, any>>();
  for (const e of list) {
    if (e.payment_mode !== 'CREDIT') { e.due = 0; e.pay_status = 'PAID_AT_PURCHASE'; continue; }
    if (!dueCache.has(e.vendor_id)) dueCache.set(e.vendor_id, new Map(billDues(db, e.vendor_id).map((b) => [b.id, b])));
    const b = dueCache.get(e.vendor_id)!.get(e.id);
    e.due = b?.due ?? 0;
    e.pay_status = b?.status ?? 'PAID';
  }
  return list;
}

export function ledgerCsv(db: Db, vendorId: number, from?: string, to?: string): string {
  const l = supplierLedger(db, vendorId, from, to);
  const cell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const out: unknown[][] = [
    [`Supplier ledger – ${l.vendor.name} (${l.vendor.code})`],
    [`Period: ${l.from ?? 'start'} to ${l.to ?? 'today'}`],
    [],
    ['Date', 'Voucher', 'Type', 'Particulars', 'Debit (paid / returned)', 'Credit (bill)', 'Balance'],
    ['', '', '', 'Opening balance', '', '', `${Math.abs(l.opening).toFixed(2)} ${l.opening >= 0 ? 'Cr' : 'Dr'}`],
    ...l.rows.map((r) => [r.date, r.number, r.type, r.particulars, r.debit || '', r.credit || '', `${Math.abs(r.balance).toFixed(2)} ${r.balance >= 0 ? 'Cr' : 'Dr'}`]),
    ['', '', '', 'Total', l.total_debit, l.total_credit, ''],
    ['', '', '', 'Closing balance', '', '', `${Math.abs(l.closing).toFixed(2)} ${l.closing >= 0 ? 'Cr' : 'Dr'}`],
  ];
  return '﻿' + out.map((r) => r.map(cell).join(',')).join('\r\n');
}
