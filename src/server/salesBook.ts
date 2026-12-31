import type { Db, StoreLocation } from './db.js';
import { AppError, round2, todayISO } from './validators.js';
import { COMPANY_STATE_CODE, adjustStock, logAudit, nextSeqFor, withTx } from './workflow.js';
import { calcPurchase } from '../shared/purchaseCalc.js';

/**
 * Sales book:
 *  - Estimates (EST/…): a price offer to a customer with the PROFIT / LOSS of every product
 *    (selling rate after discount vs our purchase cost). No stock moves. Converted into a sale later.
 *  - Sales returns against a sale:
 *      with GST bill    → credit note  CN/… (GST is reversed – reduces output GST in the GST report)
 *      without GST bill → sales return SR/… (no GST)
 *    Reason type + written reason are mandatory. Good goods go back to the store they were sold from;
 *    damaged goods go to the damaged items area.
 */

export const RETURN_REASONS = {
  DAMAGED: 'Damaged in transit / on delivery',
  DEFECTIVE: 'Defective / not working',
  WRONG_ITEM: 'Wrong item supplied',
  EXPIRED: 'Expired / short expiry',
  QUALITY: 'Quality not as agreed',
  EXCESS: 'Excess quantity supplied',
  NOT_REQUIRED: 'Customer does not need it',
  OTHER: 'Other',
} as const;
export const REFUND_MODES = ['ADJUST', 'CASH', 'UPI', 'BANK_TRANSFER', 'CARD'] as const;
export const RETURN_CONDITIONS = ['GOOD', 'DAMAGED'] as const;

export function migrateSalesBook(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_estimates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      valid_until TEXT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      gst_bill INTEGER NOT NULL DEFAULT 1,
      invoice_type TEXT NOT NULL,
      taxable_amount REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0,
      discount REAL NOT NULL DEFAULT 0,
      freight REAL NOT NULL DEFAULT 0,
      round_off REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      cost_total REAL NOT NULL DEFAULT 0,
      profit REAL NOT NULL DEFAULT 0,
      loss_lines INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CONVERTED','CANCELLED')),
      invoice_id INTEGER REFERENCES sales_invoices(id),
      cancel_reason TEXT,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sales_estimate_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      estimate_id INTEGER NOT NULL REFERENCES sales_estimates(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id),
      description TEXT,
      unit TEXT,
      qty REAL NOT NULL CHECK (qty > 0),
      rate REAL NOT NULL CHECK (rate >= 0),
      disc_pct REAL NOT NULL DEFAULT 0,
      disc_amt REAL NOT NULL DEFAULT 0,
      taxable REAL NOT NULL,
      gst_rate REAL NOT NULL DEFAULT 0,
      tax REAL NOT NULL DEFAULT 0,
      cost_rate REAL NOT NULL DEFAULT 0,
      cost_value REAL NOT NULL DEFAULT 0,
      profit REAL NOT NULL DEFAULT 0,
      margin_pct REAL
    );
    CREATE TABLE IF NOT EXISTS sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id),
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      gst_bill INTEGER NOT NULL,
      reason_code TEXT NOT NULL,
      reason TEXT NOT NULL,
      refund_mode TEXT NOT NULL,
      taxable_amount REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0,
      round_off REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sales_return_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_id INTEGER NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
      invoice_line_id INTEGER NOT NULL REFERENCES sales_invoice_lines(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_no TEXT,
      qty REAL NOT NULL CHECK (qty > 0),
      condition TEXT NOT NULL CHECK (condition IN ('GOOD','DAMAGED')),
      store TEXT NOT NULL,
      taxable REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_sales_returns_invoice ON sales_returns(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_sales_estimates_customer ON sales_estimates(customer_id);
  `);
}

const clean = (s?: string | null) => { const t = (s ?? '').trim(); return t === '' ? null : t; };
const isDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

// ---------------------------------------------------------------------------
// Purchase cost per product (for profit / loss)
// ---------------------------------------------------------------------------
/** Cost of one unit = latest purchase rate after discount, before GST (and the weighted average for reference). */
export function costRates(db: Db): Record<number, { last_rate: number; avg_rate: number; last_date: string }> {
  const rows = db.prepare(
    `SELECT l.product_id, l.qty, l.taxable, e.date, e.id AS entry_id
     FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id WHERE l.qty > 0 ORDER BY e.date, e.id, l.line_no`,
  ).all() as any[];
  // Made in-house (manufacturing journal): the effective rate counts as the buying cost too
  const hasMfg = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mfg_journals'`).get();
  if (hasMfg) {
    rows.push(...(db.prepare(
      `SELECT product_id, qty, primary_cost AS taxable, date, id AS entry_id FROM mfg_journals
       UNION ALL
       SELECT l.product_id, l.qty, l.amount AS taxable, j.date, j.id FROM mfg_journal_lines l JOIN mfg_journals j ON j.id = l.journal_id WHERE l.kind = 'BYPRODUCT'`,
    ).all() as any[]));
    rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }
  const out: Record<number, { last_rate: number; avg_rate: number; last_date: string; q: number; v: number }> = {};
  for (const r of rows) {
    const x = out[r.product_id] ?? { last_rate: 0, avg_rate: 0, last_date: '', q: 0, v: 0 };
    x.last_rate = round2(r.taxable / r.qty);
    x.last_date = r.date;
    x.q += r.qty; x.v += r.taxable;
    out[r.product_id] = x;
  }
  const res: Record<number, { last_rate: number; avg_rate: number; last_date: string }> = {};
  for (const [k, x] of Object.entries(out)) res[Number(k)] = { last_rate: x.last_rate, avg_rate: round2(x.v / x.q), last_date: x.last_date };
  return res;
}

// ---------------------------------------------------------------------------
// Estimates
// ---------------------------------------------------------------------------
export type EstimateInput = {
  customer_id: number;
  date?: string;
  valid_until?: string | null;
  gst_bill?: boolean;
  discount?: number;
  freight?: number;
  notes?: string;
  created_by?: string;
  lines: Array<{ product_id: number; description?: string; qty: number; rate: number; disc_pct?: number; disc_amt?: number | null; gst_rate?: number }>;
};

export function createEstimate(db: Db, input: EstimateInput) {
  return withTx(db, () => {
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ? AND is_active = 1`).get(input.customer_id) as any;
    if (!customer) throw new AppError(400, 'INVALID_CUSTOMER', 'Select the customer.');
    const date = input.date || todayISO();
    if (date > todayISO()) throw new AppError(400, 'FUTURE_DATE', 'Estimate date cannot be in the future.');
    const validUntil = clean(input.valid_until ?? null);
    if (validUntil && validUntil < date) throw new AppError(400, 'BAD_VALIDITY', 'Valid until cannot be before the estimate date.');
    if (!input.lines.length) throw new AppError(400, 'NO_ITEMS', 'Add at least one item.');
    const gstBill = input.gst_bill !== false;
    const products = input.lines.map((l, i) => {
      const p = db.prepare(`SELECT * FROM products WHERE id = ?`).get(l.product_id) as any;
      if (!p) throw new AppError(400, 'INVALID_PRODUCT', `Row ${i + 1}: item not found.`);
      if (!(l.rate > 0)) throw new AppError(400, 'RATE_REQUIRED', `Row ${i + 1}: enter the selling rate for ${p.name}.`);
      return p;
    });
    const interState = customer.state_code !== COMPANY_STATE_CODE;
    const calcLines = input.lines.map((l, i) => ({
      qty: l.qty, rate: l.rate, gst_rate: gstBill ? (l.gst_rate ?? products[i].gst_rate) : 0, disc_pct: l.disc_pct ?? 0, disc_amt: l.disc_amt ?? null,
    }));
    const t = calcPurchase({ lines: calcLines, inter_state: interState, discount: input.discount, freight: input.freight });
    t.lines.forEach((c, i) => { if (c.disc_amt > c.gross) throw new AppError(400, 'DISCOUNT_TOO_HIGH', `Row ${i + 1}: discount is more than the amount.`); });
    if (t.before_round < 0) throw new AppError(400, 'DISCOUNT_TOO_HIGH', 'Bill discount is more than the estimate amount.');

    const costs = costRates(db);
    const lineCalc = t.lines.map((c, i) => {
      const cost = costs[products[i].id]?.last_rate ?? 0;
      const costValue = round2(cost * input.lines[i].qty);
      const profit = round2(c.taxable - costValue);
      return { cost, costValue, profit, margin: c.taxable > 0 ? round2((profit / c.taxable) * 100) : null };
    });
    const costTotal = round2(lineCalc.reduce((s, x) => s + x.costValue, 0));
    // Bill-level discount reduces profit; freight charged is income
    const profit = round2(t.taxable_amount - t.discount + t.freight - costTotal);
    const lossLines = lineCalc.filter((x, i) => costs[products[i].id] && x.profit < 0).length;

    const number = nextSeqFor(db, 'sales_estimates', 'EST', date);
    const r = db.prepare(
      `INSERT INTO sales_estimates (number, date, valid_until, customer_id, gst_bill, invoice_type, taxable_amount, cgst, sgst, igst, discount, freight, round_off, total,
         cost_total, profit, loss_lines, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(number, date, validUntil, customer.id, gstBill ? 1 : 0, interState ? 'INTER_STATE' : 'INTRA_STATE', t.taxable_amount, t.cgst, t.sgst, t.igst,
      t.discount, t.freight, t.round_off, t.invoice_value, costTotal, profit, lossLines, clean(input.notes), clean(input.created_by));
    const id = Number(r.lastInsertRowid);
    const ins = db.prepare(
      `INSERT INTO sales_estimate_lines (estimate_id, line_no, product_id, description, unit, qty, rate, disc_pct, disc_amt, taxable, gst_rate, tax, cost_rate, cost_value, profit, margin_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    input.lines.forEach((l, i) => {
      const c = t.lines[i]; const x = lineCalc[i]; const p = products[i];
      ins.run(id, i + 1, p.id, clean(l.description) ?? p.name, p.unit, l.qty, l.rate, c.gross > 0 ? round2((c.disc_amt / c.gross) * 100) : 0, c.disc_amt,
        c.taxable, calcLines[i].gst_rate, c.tax, x.cost, x.costValue, x.profit, x.margin);
    });
    logAudit(db, 'SALES', 'CREATE_ESTIMATE', 'sales_estimate', id,
      `Estimate ${number} for ${customer.name} – ₹${t.invoice_value}${gstBill ? '' : ' (without GST)'}, ${profit >= 0 ? 'profit' : 'LOSS'} ₹${Math.abs(profit)}${lossLines ? `, ${lossLines} item(s) below cost` : ''}.`);
    return getEstimate(db, id);
  });
}

export function getEstimate(db: Db, id: number) {
  const e = db.prepare(
    `SELECT e.*, c.name AS customer_name, c.code AS customer_code, c.phone AS customer_phone, c.gstin AS customer_gstin, c.state_code AS customer_state_code,
            c.address AS customer_address, c.pincode AS customer_pincode, s.number AS invoice_number
     FROM sales_estimates e JOIN customers c ON c.id = e.customer_id LEFT JOIN sales_invoices s ON s.id = e.invoice_id WHERE e.id = ?`,
  ).get(id) as any;
  if (!e) throw new AppError(404, 'NOT_FOUND', 'Estimate not found.');
  e.lines = db.prepare(
    `SELECT l.*, p.sku AS item_code, p.hsn_code FROM sales_estimate_lines l JOIN products p ON p.id = l.product_id WHERE l.estimate_id = ? ORDER BY l.line_no`,
  ).all(id);
  return e;
}

export function listEstimates(db: Db) {
  return db.prepare(
    `SELECT e.id, e.number, e.date, e.valid_until, e.status, e.gst_bill, e.total, e.taxable_amount, e.cost_total, e.profit, e.loss_lines, e.customer_id,
            c.name AS customer_name, s.number AS invoice_number, e.invoice_id,
            (SELECT COUNT(*) FROM sales_estimate_lines l WHERE l.estimate_id = e.id) AS items
     FROM sales_estimates e JOIN customers c ON c.id = e.customer_id LEFT JOIN sales_invoices s ON s.id = e.invoice_id ORDER BY e.id DESC`,
  ).all();
}

export function cancelEstimate(db: Db, id: number, reason: string) {
  const why = String(reason ?? '').trim();
  if (why.length < 5) throw new AppError(400, 'REASON_REQUIRED', 'Write why the estimate is cancelled (at least 5 letters).');
  return withTx(db, () => {
    const e = db.prepare(`SELECT * FROM sales_estimates WHERE id = ?`).get(id) as any;
    if (!e) throw new AppError(404, 'NOT_FOUND', 'Estimate not found.');
    if (e.status !== 'OPEN') throw new AppError(409, 'ESTIMATE_CLOSED', `Estimate ${e.number} is already ${String(e.status).toLowerCase()}.`);
    db.prepare(`UPDATE sales_estimates SET status = 'CANCELLED', cancel_reason = ? WHERE id = ?`).run(why.slice(0, 300), id);
    logAudit(db, 'SALES', 'CANCEL_ESTIMATE', 'sales_estimate', id, `Estimate ${e.number} cancelled: ${why}`);
    return getEstimate(db, id);
  });
}

// ---------------------------------------------------------------------------
// Sales returns
// ---------------------------------------------------------------------------
/** A sale with what can still be returned on each line. */
export function returnableSale(db: Db, invoiceId: number) {
  const s = db.prepare(
    `SELECT s.id, s.number, s.date, s.gst_bill, s.payment_mode, s.invoice_type, s.net_receivable, s.customer_id, c.name AS customer_name, c.code AS customer_code
     FROM sales_invoices s JOIN customers c ON c.id = s.customer_id WHERE s.id = ?`,
  ).get(invoiceId) as any;
  if (!s) throw new AppError(404, 'NOT_FOUND', 'Sale not found.');
  s.lines = (db.prepare(
    `SELECT l.id, l.line_no, l.product_id, l.description, l.unit, l.qty, l.rate, l.mrp, l.taxable, l.gst_rate, l.cgst, l.sgst, l.igst, l.batch_no, p.sku AS item_code,
            COALESCE((SELECT SUM(rl.qty) FROM sales_return_lines rl WHERE rl.invoice_line_id = l.id), 0) AS returned
     FROM sales_invoice_lines l JOIN products p ON p.id = l.product_id WHERE l.invoice_id = ? ORDER BY l.line_no`,
  ).all(invoiceId) as any[]).map((l) => ({
    ...l,
    returnable: round2(l.qty - l.returned),
    unit_value: round2((l.taxable + l.cgst + l.sgst + l.igst) / l.qty),
  }));
  s.returned_total = round2((db.prepare(`SELECT COALESCE(SUM(total), 0) AS n FROM sales_returns WHERE invoice_id = ?`).get(invoiceId) as any).n);
  return s;
}

export type SalesReturnInput = {
  invoice_id: number;
  date?: string;
  reason_code: string;
  reason: string;
  refund_mode: (typeof REFUND_MODES)[number];
  created_by?: string;
  lines: Array<{ line_id: number; qty: number; condition: (typeof RETURN_CONDITIONS)[number] }>;
};

export function createSalesReturn(db: Db, input: SalesReturnInput) {
  if (!(input.reason_code in RETURN_REASONS)) throw new AppError(400, 'REASON_TYPE_REQUIRED', 'Choose the reason type for the return.');
  const reason = String(input.reason ?? '').trim().replace(/\s+/g, ' ').slice(0, 300);
  if (reason.length < 5) throw new AppError(400, 'REASON_REQUIRED', 'Write the reason for the return (at least 5 letters) – it is mandatory.');
  if (!(REFUND_MODES as readonly string[]).includes(input.refund_mode)) throw new AppError(400, 'REFUND_MODE', 'Choose how the money is given back.');
  const lines = input.lines.filter((l) => l.qty > 0);
  if (!lines.length) throw new AppError(400, 'NO_ITEMS', 'Enter the quantity returned for at least one item.');

  return withTx(db, () => {
    const sale = returnableSale(db, input.invoice_id);
    const date = input.date || todayISO();
    if (!isDate(date)) throw new AppError(400, 'INVALID_DATE', 'Enter a valid return date.');
    if (date > todayISO()) throw new AppError(400, 'FUTURE_DATE', 'Return date cannot be in the future.');
    if (date < sale.date) throw new AppError(400, 'BEFORE_SALE', `Return date cannot be before the sale date (${sale.date.split('-').reverse().join('/')}).`);
    if (input.refund_mode === 'ADJUST' && sale.payment_mode !== 'CREDIT') {
      throw new AppError(400, 'NOT_CREDIT', `${sale.number} was paid by ${String(sale.payment_mode).replace('_', ' ').toLowerCase()} – refund the money (Cash / UPI / Bank / Card) instead of adjusting the account.`);
    }
    const byId = new Map<number, any>(sale.lines.map((l: any) => [l.id, l]));
    const seen = new Set<number>();
    const plan = lines.map((x) => {
      const l = byId.get(x.line_id);
      if (!l) throw new AppError(400, 'INVALID_LINE', 'An item is not on this sale.');
      if (seen.has(l.id)) throw new AppError(400, 'DUPLICATE_LINE', `${l.description} is listed twice.`);
      seen.add(l.id);
      if (!(RETURN_CONDITIONS as readonly string[]).includes(x.condition)) throw new AppError(400, 'CONDITION', `${l.description}: choose Good or Damaged.`);
      if (x.qty > l.returnable + 1e-9) throw new AppError(422, 'TOO_MANY', `${l.description}: only ${l.returnable} ${l.unit} can be returned (sold ${l.qty}, already returned ${l.returned}).`);
      const f = x.qty / l.qty;
      // store it was sold from (largest quantity taken out for this sale)
      const from = db.prepare(
        `SELECT store, -SUM(qty_delta) AS q FROM stock_ledger WHERE ref_type = 'sales_invoice' AND ref_id = ? AND product_id = ? AND qty_delta < 0 GROUP BY store ORDER BY q DESC LIMIT 1`,
      ).get(sale.id, l.product_id) as any;
      const store = (x.condition === 'DAMAGED' ? 'DAMAGED_HOLD' : from?.store ?? 'FINISHED_GOODS_STORE') as StoreLocation;
      return {
        l, qty: x.qty, condition: x.condition, store,
        taxable: round2(l.taxable * f), cgst: round2(l.cgst * f), sgst: round2(l.sgst * f), igst: round2(l.igst * f),
      };
    });
    const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => round2(plan.reduce((s, p) => s + p[k], 0));
    const taxable = sum('taxable'); const cgst = sum('cgst'); const sgst = sum('sgst'); const igst = sum('igst');
    const before = round2(taxable + cgst + sgst + igst);
    const total = Math.round(before);
    const roundOff = round2(total - before);

    const gstBill = !!sale.gst_bill;
    const number = nextSeqFor(db, 'sales_returns', gstBill ? 'CN' : 'SR', date);
    const r = db.prepare(
      `INSERT INTO sales_returns (number, date, invoice_id, customer_id, gst_bill, reason_code, reason, refund_mode, taxable_amount, cgst, sgst, igst, round_off, total, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(number, date, sale.id, sale.customer_id, gstBill ? 1 : 0, input.reason_code, reason, input.refund_mode, taxable, cgst, sgst, igst, roundOff, total, clean(input.created_by));
    const id = Number(r.lastInsertRowid);
    const ins = db.prepare(
      `INSERT INTO sales_return_lines (return_id, invoice_line_id, product_id, batch_no, qty, condition, store, taxable, cgst, sgst, igst) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const why = `${RETURN_REASONS[input.reason_code as keyof typeof RETURN_REASONS]} – ${reason}`;
    for (const p of plan) {
      ins.run(id, p.l.id, p.l.product_id, p.l.batch_no, p.qty, p.condition, p.store, p.taxable, p.cgst, p.sgst, p.igst);
      adjustStock(db, {
        productId: p.l.product_id, store: p.store, delta: p.qty, movementType: p.condition === 'GOOD' ? 'SALES_RETURN' : 'SALES_RETURN_DAMAGED',
        refType: 'sales_return', refId: id, refNumber: number, notes: `Returned by ${sale.customer_name} (${sale.number}) – ${why}`,
      });
    }
    logAudit(db, 'SALES', 'CREATE_SALES_RETURN', 'sales_return', id,
      `${number}: ${sale.customer_name} returned goods from ${sale.number} – ₹${total}${gstBill ? ` (GST reversed ₹${round2(cgst + sgst + igst)})` : ' (without GST)'}. Reason: ${why}`);
    return getSalesReturn(db, id);
  });
}

export function getSalesReturn(db: Db, id: number) {
  const r = db.prepare(
    `SELECT r.*, s.number AS invoice_number, s.date AS invoice_date, s.invoice_type, s.payment_mode AS invoice_payment_mode,
            c.name AS customer_name, c.code AS customer_code, c.phone AS customer_phone, COALESCE(NULLIF(s.bill_gstin, ''), c.gstin) AS customer_gstin,
            c.state_code AS customer_state_code, c.address AS customer_address, c.pincode AS customer_pincode
     FROM sales_returns r JOIN sales_invoices s ON s.id = r.invoice_id JOIN customers c ON c.id = r.customer_id WHERE r.id = ?`,
  ).get(id) as any;
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Debit note not found.');
  r.reason_label = RETURN_REASONS[r.reason_code as keyof typeof RETURN_REASONS] ?? r.reason_code;
  r.lines = db.prepare(
    `SELECT rl.*, l.description, l.unit, l.rate, l.gst_rate, p.sku AS item_code, p.hsn_code
     FROM sales_return_lines rl JOIN sales_invoice_lines l ON l.id = rl.invoice_line_id JOIN products p ON p.id = rl.product_id WHERE rl.return_id = ? ORDER BY rl.id`,
  ).all(id);
  return r;
}

export function listSalesReturns(db: Db) {
  return (db.prepare(
    `SELECT r.id, r.number, r.date, r.gst_bill, r.reason_code, r.reason, r.refund_mode, r.taxable_amount, r.cgst, r.sgst, r.igst, r.total, r.created_by,
            r.invoice_id, s.number AS invoice_number, c.name AS customer_name,
            (SELECT COUNT(*) FROM sales_return_lines rl WHERE rl.return_id = r.id) AS items,
            (SELECT COALESCE(SUM(qty), 0) FROM sales_return_lines rl WHERE rl.return_id = r.id AND rl.condition = 'DAMAGED') AS damaged_qty
     FROM sales_returns r JOIN sales_invoices s ON s.id = r.invoice_id JOIN customers c ON c.id = r.customer_id ORDER BY r.id DESC`,
  ).all() as any[]).map((r) => ({ ...r, reason_label: RETURN_REASONS[r.reason_code as keyof typeof RETURN_REASONS] ?? r.reason_code }));
}
