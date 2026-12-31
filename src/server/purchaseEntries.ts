import type { Db } from './db.js';
import { AppError, todayISO } from './validators.js';
import { COMPANY_STATE_CODE, adjustStock, logAudit, nextSeq, targetStoreForCategory, withTx } from './workflow.js';
import { calcPurchase, MAX_ROUND_OFF } from '../shared/purchaseCalc.js';
import { endOfMonth, SQL_END_OF_MONTH } from '../shared/expiryMonth.js';
import { entryVerified } from './goodsReceipt.js';
import { entryReturnNumber, supplierBalance } from './purchaseBook.js';

/**
 * Purchase entry – the supplier's bill typed in by the Purchase Manager
 * (supplier, invoice no./date, items with MRP / rate / discount, GST, freight, round-off, net payable).
 */
export const PURCHASE_PAYMENT_MODES = ['CREDIT', 'CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'MULTIPLE'] as const;
/** Invoice type the supplier works on (shown as Cash / Credit / Transfer / Multiple). */
export const INVOICE_TYPES = ['CASH', 'CREDIT', 'BANK_TRANSFER', 'MULTIPLE'] as const;
export const GODOWNS = ['MAIN_GODOWN', 'RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'FINISHED_GOODS_STORE'] as const;

export type PurchaseEntryInput = {
  date?: string;
  invoice_no: string;
  invoice_date: string;
  po_id?: number | null;
  vendor_id: number;
  reverse_charge?: boolean;
  payment_mode: (typeof PURCHASE_PAYMENT_MODES)[number];
  credit_days?: number | null;
  godown: (typeof GODOWNS)[number];
  cess?: number;
  discount?: number;
  freight?: number;
  tcs?: number;
  /** Round-off typed by hand; null/absent = automatic */
  round_off?: number | null;
  notes?: string;
  /** Total printed on the supplier's bill – must match the calculated net payable */
  bill_amount?: number;
  created_by?: string;
  lines: Array<{
    product_id?: number | null;
    /** A product not in the list yet – created with this item code (a random one if missing or taken) */
    new_product?: { name: string; sku?: string; unit?: string } | null;
    description?: string;
    /** Batch / lot number printed on the supplier's bill (optional) */
    batch_no?: string | null;
    /** Expiry date YYYY-MM-DD (optional) */
    expiry_date?: string | null;
    qty: number;
    mrp?: number;
    rate: number;
    disc_pct?: number;
    disc_amt?: number | null;
    gst_rate?: number;
  }>;
};

const skuTaken = (db: Db, sku: string) => !!db.prepare(`SELECT 1 FROM products WHERE upper(sku) = upper(?)`).get(sku);

/** Two letters from the product name ("Stainless Steel" → SS, "Bolt" → BO). */
export function codePrefix(name: string): string {
  // Use words that start with a letter (skip sizes like "6205" or "(2mm)")
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => /^[A-Z]/.test(w));
  const p = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 2);
  return (p + 'XX').slice(0, 2);
}

/** Item code like SS01: two letters from the name + the next free number. */
export function itemCodeFor(db: Db, name: string): string {
  const prefix = codePrefix(name);
  for (let n = 1; n < 10000; n++) {
    const code = prefix + String(n).padStart(2, '0');
    if (!skuTaken(db, code)) return code;
  }
  throw new AppError(500, 'NO_ITEM_CODE', 'Could not make a free item code – try again.');
}

/** Adds a product typed in a purchase entry. Keeps the suggested code if it is free, else gives a new random one. */
function createProductWithCode(db: Db, p: { name: string; sku?: string; unit?: string; gst_rate?: number; rate: number }) {
  const wanted = (p.sku ?? '').trim().toUpperCase();
  const sku = /^[A-Z0-9][A-Z0-9-]{1,19}$/.test(wanted) && !skuTaken(db, wanted) ? wanted : itemCodeFor(db, p.name);
  const unit = (p.unit ?? '').trim().toUpperCase().slice(0, 10) || 'PCS';
  const r = db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code, gst_rate, standard_cost) VALUES (?, ?, 'RAW_MATERIAL', ?, '', ?, ?)`)
    .run(sku, p.name.slice(0, 120), unit, p.gst_rate ?? 18, p.rate);
  const id = Number(r.lastInsertRowid);
  logAudit(db, 'MASTERS', 'CREATE_PRODUCT', 'product', id, `Product ${sku} – ${p.name} added from purchase entry.`);
  return db.prepare(`SELECT * FROM products WHERE id = ?`).get(id) as any;
}

/**
 * One-time change of old product codes (RM-101, SP-201 …) to the short style (CR01, SB01 …).
 * Runs once per database; codes added later by hand are left alone.
 */
export function recodeProductsOnce(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)`);
  if (db.prepare(`SELECT 1 FROM app_meta WHERE key = 'product_codes_v2'`).get()) return;
  withTx(db, () => {
    const rows = db.prepare(`SELECT id, sku, name FROM products ORDER BY id`).all() as Array<{ id: number; sku: string; name: string }>;
    const upd = db.prepare(`UPDATE products SET sku = ? WHERE id = ?`);
    for (const p of rows) {
      if (/^[A-Z]{2}\d{2,}$/.test(p.sku)) continue;
      const code = itemCodeFor(db, p.name);
      upd.run(code, p.id);
      logAudit(db, 'MASTERS', 'RECODE_PRODUCT', 'product', p.id, `Item code ${p.sku} changed to ${code} (${p.name}).`);
    }
    db.prepare(`INSERT INTO app_meta (key, value) VALUES ('product_codes_v2', datetime('now'))`).run();
  });
}

/** Where a purchase entry's goods sit: new entries wait in RECEIVING until checked in 2A; older ones went straight to their store. */
const purchaseStore = (pending: boolean, category: any) => (pending ? 'RECEIVING' : targetStoreForCategory(category));

/** Remove the stock an entry added (used when the entry is edited). */
function reversePurchaseStock(db: Db, entry: { id: number; number: string; receipt_status?: string }) {
  const pending = entry.receipt_status === 'PENDING';
  const lines = db.prepare(
    `SELECT l.product_id, l.qty, p.category, p.name FROM purchase_entry_lines l JOIN products p ON p.id = l.product_id WHERE l.entry_id = ?`,
  ).all(entry.id) as Array<{ product_id: number; qty: number; category: any; name: string }>;
  for (const l of lines) {
    try {
      adjustStock(db, { productId: l.product_id, store: purchaseStore(pending, l.category), delta: -l.qty, movementType: 'PURCHASE_EDIT', refType: 'purchase_entry', refId: entry.id, refNumber: entry.number, notes: 'Bill edited – old quantity taken out' });
    } catch (e: any) {
      if (e?.code === 'INSUFFICIENT_STOCK') {
        throw new AppError(422, 'STOCK_ALREADY_USED', `Cannot edit ${entry.number}: some ${l.name} from this bill has already been used or sold, so its old quantity (${l.qty}) cannot be taken back out of stock.`);
      }
      throw e;
    }
  }
}

/** Purchase entries saved before stock was linked: add their goods to stock once. */
export function addMissingPurchaseStock(db: Db): void {
  const entries = db.prepare(
    `SELECT e.id, e.number, e.invoice_no, e.receipt_status, v.name AS vendor_name FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id
     WHERE NOT EXISTS (SELECT 1 FROM stock_ledger s WHERE s.ref_type = 'purchase_entry' AND s.ref_id = e.id) ORDER BY e.id`,
  ).all() as Array<{ id: number; number: string; invoice_no: string; receipt_status: string; vendor_name: string }>;
  if (!entries.length) return;
  withTx(db, () => {
    for (const e of entries) {
      const lines = db.prepare(`SELECT l.product_id, l.qty, p.category FROM purchase_entry_lines l JOIN products p ON p.id = l.product_id WHERE l.entry_id = ?`).all(e.id) as any[];
      for (const l of lines) {
        adjustStock(db, { productId: l.product_id, store: purchaseStore(e.receipt_status === 'PENDING', l.category), delta: l.qty, movementType: 'PURCHASE', refType: 'purchase_entry', refId: e.id, refNumber: e.number, notes: `Bill ${e.invoice_no} – ${e.vendor_name}` });
      }
    }
  });
}

/** Current stock: every product that has stock or has moved, with total quantity, last purchase rate and value. */
export function currentStock(db: Db) {
  return db.prepare(
    `SELECT p.id AS product_id, p.sku, p.name, p.unit, p.category,
            COALESCE((SELECT SUM(qty) FROM stock_balances b WHERE b.product_id = p.id), 0) AS qty,
            (SELECT l.rate FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id WHERE l.product_id = p.id ORDER BY e.date DESC, e.id DESC LIMIT 1) AS last_rate,
            (SELECT MAX(e.date) FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id WHERE l.product_id = p.id) AS last_purchase,
            (SELECT MAX(created_at) FROM stock_ledger s WHERE s.product_id = p.id) AS last_movement
     FROM products p
     WHERE EXISTS (SELECT 1 FROM stock_ledger s WHERE s.product_id = p.id) OR EXISTS (SELECT 1 FROM stock_balances b WHERE b.product_id = p.id AND b.qty <> 0)
     ORDER BY p.name`,
  ).all().map((r: any) => ({ ...r, value: Math.round((r.qty * (r.last_rate ?? 0)) * 100) / 100 }));
}

/** One product's stock: where it is kept and every movement in and out (newest first). */
export function productStock(db: Db, productId: number) {
  const product = db.prepare(`SELECT id, sku, name, unit, category FROM products WHERE id = ?`).get(productId) as any;
  if (!product) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
  const stores = db.prepare(`SELECT store, qty FROM stock_balances WHERE product_id = ? AND qty <> 0 ORDER BY store`).all(productId);
  const movements = db.prepare(
    `SELECT s.id, s.created_at, s.store, s.movement_type, s.qty_delta, s.ref_type, s.ref_id, s.ref_number, s.notes
     FROM stock_ledger s WHERE s.product_id = ? ORDER BY s.id DESC`,
  ).all(productId);
  const qty = (stores as any[]).reduce((a, b) => a + b.qty, 0);
  return { product, qty: Math.round(qty * 1000) / 1000, stores, movements };
}

export function migratePurchaseEntries(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      invoice_no TEXT NOT NULL,
      invoice_date TEXT NOT NULL,
      po_id INTEGER REFERENCES purchase_orders(id),
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      invoice_type TEXT NOT NULL CHECK (invoice_type IN ('INTRA_STATE','INTER_STATE')),
      reverse_charge INTEGER NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL CHECK (payment_mode IN ('CREDIT','CASH','UPI','CARD','BANK_TRANSFER','MULTIPLE')),
      godown TEXT NOT NULL,
      taxable_amount REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0,
      cess REAL NOT NULL DEFAULT 0,
      discount REAL NOT NULL DEFAULT 0,
      freight REAL NOT NULL DEFAULT 0,
      round_off REAL NOT NULL DEFAULT 0,
      invoice_value REAL NOT NULL,
      tcs REAL NOT NULL DEFAULT 0,
      net_payable REAL NOT NULL,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (vendor_id, invoice_no)
    );
    CREATE TABLE IF NOT EXISTS purchase_entry_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES purchase_entries(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id),
      description TEXT,
      unit TEXT,
      qty REAL NOT NULL CHECK (qty > 0),
      mrp REAL NOT NULL DEFAULT 0,
      rate REAL NOT NULL CHECK (rate >= 0),
      disc_pct REAL NOT NULL DEFAULT 0,
      disc_amt REAL NOT NULL DEFAULT 0,
      taxable REAL NOT NULL,
      gst_rate REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0
    );
  `);
  allowMultiplePayment(db);
  const pcols = new Set((db.prepare(`PRAGMA table_info(purchase_entries)`).all() as any[]).map((c) => c.name));
  // Purchase conversion on products: bought in purchase_unit, 1 purchase_unit = conversion × unit
  const prodCols = new Set((db.prepare(`PRAGMA table_info(products)`).all() as any[]).map((c) => c.name));
  if (!prodCols.has('purchase_unit')) db.exec(`ALTER TABLE products ADD COLUMN purchase_unit TEXT NOT NULL DEFAULT ''`);
  if (!prodCols.has('conversion')) db.exec(`ALTER TABLE products ADD COLUMN conversion REAL NOT NULL DEFAULT 1`);
  if (!pcols.has('bill_amount')) db.exec(`ALTER TABLE purchase_entries ADD COLUMN bill_amount REAL`);
  if (!pcols.has('credit_days')) db.exec(`ALTER TABLE purchase_entries ADD COLUMN credit_days INTEGER`);
  const qcols = new Set((db.prepare(`PRAGMA table_info(quotations)`).all() as any[]).map((c) => c.name));
  const lcols = new Set((db.prepare(`PRAGMA table_info(purchase_entry_lines)`).all() as any[]).map((c) => c.name));
  if (!lcols.has('batch_no')) db.exec(`ALTER TABLE purchase_entry_lines ADD COLUMN batch_no TEXT`);
  if (!lcols.has('expiry_date')) db.exec(`ALTER TABLE purchase_entry_lines ADD COLUMN expiry_date TEXT`);
  // Expiry is a month now: move any older full dates to the last day of their month
  db.exec(`UPDATE purchase_entry_lines SET expiry_date = ${SQL_END_OF_MONTH('expiry_date')} WHERE expiry_date IS NOT NULL AND expiry_date <> ${SQL_END_OF_MONTH('expiry_date')}`);
  if (!qcols.has('invoice_type')) db.exec(`ALTER TABLE quotations ADD COLUMN invoice_type TEXT NOT NULL DEFAULT 'CREDIT'`);
  // Credit period in days – only for Credit invoices
  if (!qcols.has('credit_days')) db.exec(`ALTER TABLE quotations ADD COLUMN credit_days INTEGER`);
}

/** Older databases only allowed CREDIT/CASH/UPI/CARD/BANK_TRANSFER – rebuild the table once so MULTIPLE is allowed too. */
function allowMultiplePayment(db: Db): void {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'purchase_entries'`).get() as { sql: string } | undefined;
  if (!row || row.sql.includes("'MULTIPLE'")) return;
  const newSql = row.sql
    .replace("'BANK_TRANSFER')", "'BANK_TRANSFER','MULTIPLE')")
    .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?purchase_entries"?/i, 'CREATE TABLE purchase_entries_new');
  if (!newSql.includes("'MULTIPLE'") || !newSql.includes('purchase_entries_new')) throw new Error('Could not upgrade purchase_entries table.');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(newSql);
    db.exec('INSERT INTO purchase_entries_new SELECT * FROM purchase_entries');
    db.exec('DROP TABLE purchase_entries');
    db.exec('ALTER TABLE purchase_entries_new RENAME TO purchase_entries');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/** Supplier account balance from the supplier ledger: bills − returns − payments (Cr. = we owe). */
export function vendorCreditBalance(db: Db, vendorId: number): number {
  return supplierBalance(db, vendorId);
}

export function createPurchaseEntry(db: Db, input: PurchaseEntryInput) {
  return savePurchaseEntry(db, input, null);
}

/** Edit a saved purchase entry – same checks as a new one; the PE number stays the same. */
export function updatePurchaseEntry(db: Db, id: number, input: PurchaseEntryInput) {
  return savePurchaseEntry(db, input, id);
}

function savePurchaseEntry(db: Db, input: PurchaseEntryInput, editId: number | null) {
  return withTx(db, () => {
    const old = editId == null ? null : (db.prepare(`SELECT * FROM purchase_entries WHERE id = ?`).get(editId) as any);
    if (editId != null && !old) throw new AppError(404, 'NOT_FOUND', 'Purchase entry not found.');
    if (old) {
      const grn = entryVerified(db, old.id);
      if (grn) throw new AppError(422, 'ALREADY_RECEIVED', `Cannot edit ${old.number}: its goods were already checked and sent to the warehouse (${grn}).`);
      const ret = entryReturnNumber(db, old.id);
      if (ret) throw new AppError(422, 'HAS_RETURN', `Cannot edit ${old.number}: a purchase return (${ret}) was made against it.`);
    }
    // New bills wait in RECEIVING until checked in 2A. Receive Goods; older (already received) bills keep using their store.
    const pending = !old || old.receipt_status === 'PENDING';
    const vendor = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(input.vendor_id) as any;
    if (!vendor) throw new AppError(400, 'INVALID_VENDOR', 'Select the supplier.');
    if (vendor.status !== 'ACTIVE') {
      throw new AppError(422, 'VENDOR_NOT_ACTIVE', `${vendor.name} is not active yet – the vendor must be approved and sent the acceptance before a purchase entry.`);
    }
    const invoiceNo = input.invoice_no.trim();
    if (!invoiceNo) throw new AppError(400, 'INVOICE_NO_REQUIRED', 'Enter the supplier invoice number.');
    const dup = db.prepare(`SELECT number FROM purchase_entries WHERE vendor_id = ? AND lower(invoice_no) = lower(?) AND id IS NOT ?`).get(vendor.id, invoiceNo, editId) as any;
    if (dup) throw new AppError(409, 'DUPLICATE_INVOICE', `Invoice ${invoiceNo} from ${vendor.name} is already entered (${dup.number}).`);

    const date = input.date || todayISO();
    if (input.invoice_date > date) throw new AppError(400, 'INVOICE_DATE_AFTER_PURCHASE', 'Invoice date cannot be after the purchase date.');

    if (input.po_id != null) {
      const po = db.prepare(`SELECT * FROM purchase_orders WHERE id = ?`).get(input.po_id) as any;
      if (!po) throw new AppError(400, 'INVALID_PO', 'Purchase order not found.');
      if (po.vendor_id !== vendor.id) throw new AppError(400, 'PO_VENDOR_MISMATCH', `${po.number} is for a different supplier.`);
    }

    if (!input.lines.length) throw new AppError(400, 'NO_ITEMS', 'Add at least one item.');
    const products = input.lines.map((l, i) => {
      if (l.product_id != null) {
        const p = db.prepare(`SELECT * FROM products WHERE id = ?`).get(l.product_id) as any;
        if (!p) throw new AppError(400, 'INVALID_PRODUCT', `Row ${i + 1}: item not found.`);
        return p;
      }
      const name = (l.new_product?.name ?? '').trim();
      if (!name) throw new AppError(400, 'INVALID_PRODUCT', `Row ${i + 1}: enter the product name.`);
      const same = db.prepare(`SELECT * FROM products WHERE lower(name) = lower(?)`).get(name) as any;
      if (same) return same;
      return createProductWithCode(db, { name, sku: l.new_product?.sku, unit: l.new_product?.unit, gst_rate: l.gst_rate, rate: l.rate });
    });
    const interState = vendor.state_code !== COMPANY_STATE_CODE;
    const calcLines = input.lines.map((l, i) => ({
      qty: l.qty,
      rate: l.rate,
      gst_rate: l.gst_rate ?? products[i].gst_rate,
      disc_pct: l.disc_pct ?? 0,
      disc_amt: l.disc_amt ?? null,
    }));
    const t = calcPurchase({ lines: calcLines, inter_state: interState, cess: input.cess, discount: input.discount, freight: input.freight, tcs: input.tcs, round_off: input.round_off ?? null });
    if (Math.abs(t.round_off) > MAX_ROUND_OFF) throw new AppError(400, 'ROUND_OFF_TOO_HIGH', `Round off can be at most ₹${MAX_ROUND_OFF} either way.`);
    t.lines.forEach((c, i) => {
      if (c.disc_amt > c.gross) throw new AppError(400, 'DISCOUNT_TOO_HIGH', `Row ${i + 1}: discount is more than the amount.`);
    });
    if (t.before_round < 0) throw new AppError(400, 'DISCOUNT_TOO_HIGH', 'Bill discount is more than the bill amount.');

    if (input.bill_amount != null && Math.round(input.bill_amount * 100) !== Math.round(t.net_payable * 100)) {
      const diff = Math.round((t.net_payable - input.bill_amount) * 100) / 100;
      throw new AppError(400, 'BILL_AMOUNT_MISMATCH',
        `Bill amount ₹${input.bill_amount.toFixed(2)} does not match the total ₹${t.net_payable.toFixed(2)} (difference ₹${Math.abs(diff).toFixed(2)}). Check the items, rates and charges.`);
    }

    const fields = [
      date, invoiceNo, input.invoice_date, input.po_id ?? null, vendor.id, interState ? 'INTER_STATE' : 'INTRA_STATE',
      input.reverse_charge ? 1 : 0, input.payment_mode, input.godown,
      t.taxable_amount, t.cgst, t.sgst, t.igst, t.cess, t.discount, t.freight, t.round_off, t.invoice_value, t.tcs, t.net_payable,
    ] as const;
    let id: number;
    let number: string;
    if (old) {
      id = old.id;
      number = old.number;
      db.prepare(
        `UPDATE purchase_entries SET date = ?, invoice_no = ?, invoice_date = ?, po_id = ?, vendor_id = ?, invoice_type = ?, reverse_charge = ?, payment_mode = ?, godown = ?,
           taxable_amount = ?, cgst = ?, sgst = ?, igst = ?, cess = ?, discount = ?, freight = ?, round_off = ?, invoice_value = ?, tcs = ?, net_payable = ?,
           notes = ?, bill_amount = ?, credit_days = ? WHERE id = ?`,
      ).run(...fields, (input.notes ?? '').trim() || null, input.bill_amount ?? null, input.payment_mode === 'CREDIT' ? (input.credit_days ?? 15) : null, id);
      // Take the old bill's goods back out of stock before the changed lines go in
      reversePurchaseStock(db, old);
      db.prepare(`DELETE FROM purchase_entry_lines WHERE entry_id = ?`).run(id);
    } else {
    number = nextSeq(db, 'purchase_entries', 'PE');
    const r = db.prepare(
      `INSERT INTO purchase_entries (number, date, invoice_no, invoice_date, po_id, vendor_id, invoice_type, reverse_charge, payment_mode, godown,
         taxable_amount, cgst, sgst, igst, cess, discount, freight, round_off, invoice_value, tcs, net_payable, notes, created_by, bill_amount, credit_days, receipt_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
    ).run(
      number, date, invoiceNo, input.invoice_date, input.po_id ?? null, vendor.id, interState ? 'INTER_STATE' : 'INTRA_STATE',
      input.reverse_charge ? 1 : 0, input.payment_mode, input.godown,
      t.taxable_amount, t.cgst, t.sgst, t.igst, t.cess, t.discount, t.freight, t.round_off, t.invoice_value, t.tcs, t.net_payable,
      (input.notes ?? '').trim() || null, (input.created_by ?? '').trim() || null, input.bill_amount ?? null, input.payment_mode === 'CREDIT' ? (input.credit_days ?? 15) : null,
    );
    id = Number(r.lastInsertRowid);
    }
    const ins = db.prepare(
      `INSERT INTO purchase_entry_lines (entry_id, line_no, product_id, description, unit, qty, mrp, rate, disc_pct, disc_amt, taxable, gst_rate, cgst, sgst, igst, batch_no, expiry_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    input.lines.forEach((l, i) => {
      const c = t.lines[i];
      const p = products[i];
      const discPct = c.gross > 0 ? Math.round((c.disc_amt / c.gross) * 10000) / 100 : 0;
      ins.run(id, i + 1, p.id, (l.description ?? '').trim() || p.name, p.unit, l.qty, l.mrp ?? 0, l.rate, discPct, c.disc_amt, c.taxable, calcLines[i].gst_rate, c.cgst, c.sgst, c.igst,
        (l.batch_no ?? '').trim() || null, endOfMonth(l.expiry_date)); // expiry = month → last day of it
      // Goods bought show in current stock at once – waiting in RECEIVING until checked and sent to a warehouse (2A)
      adjustStock(db, { productId: p.id, store: purchaseStore(pending, p.category), delta: l.qty, movementType: 'PURCHASE', refType: 'purchase_entry', refId: id, refNumber: number, notes: `Bill ${invoiceNo} – ${vendor.name}` });
    });
    if (old) {
      logAudit(db, 'PURCHASE_ENTRY', 'UPDATE_PURCHASE_ENTRY', 'purchase_entry', id,
        `${number} changed: invoice ${invoiceNo} from ${vendor.name} – net payable ₹${old.net_payable} → ₹${t.net_payable}.`);
    } else {
      logAudit(db, 'PURCHASE_ENTRY', 'CREATE_PURCHASE_ENTRY', 'purchase_entry', id,
        `${number}: invoice ${invoiceNo} from ${vendor.name} – net payable ₹${t.net_payable} (${input.payment_mode.replace('_', ' ').toLowerCase()}).`);
    }
    return getPurchaseEntry(db, id);
  });
}

export function getPurchaseEntry(db: Db, id: number) {
  const e = db.prepare(
    `SELECT e.*, v.code AS vendor_code, v.name AS vendor_name, v.gstin AS vendor_gstin, po.number AS po_number
     FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id LEFT JOIN purchase_orders po ON po.id = e.po_id WHERE e.id = ?`,
  ).get(id) as any;
  if (!e) throw new AppError(404, 'NOT_FOUND', 'Purchase entry not found.');
  e.reverse_charge = !!e.reverse_charge;
  e.lines = db.prepare(
    `SELECT l.*, p.sku AS item_code FROM purchase_entry_lines l JOIN products p ON p.id = l.product_id WHERE l.entry_id = ? ORDER BY l.line_no`,
  ).all(id);
  return e;
}

export function listPurchaseEntries(db: Db) {
  return db.prepare(
    `SELECT e.id, e.number, e.date, e.invoice_no, e.invoice_date, e.payment_mode, e.net_payable, e.receipt_status, v.name AS vendor_name, po.number AS po_number
     FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id LEFT JOIN purchase_orders po ON po.id = e.po_id ORDER BY e.id DESC`,
  ).all();
}
