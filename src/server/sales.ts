import type { Db, StoreLocation } from './db.js';
import { AppError, todayISO, validateGstin } from './validators.js';
import { COMPANY_STATE_CODE, adjustStock, logAudit, nextSeqFor, targetStoreForCategory, withTx } from './workflow.js';
import { calcPurchase } from '../shared/purchaseCalc.js';
import { expiryText, SQL_END_OF_MONTH } from '../shared/expiryMonth.js';

/**
 * Sales – customers and the sales entry (our GST invoice to a customer):
 * customer, invoice date, items with MRP / rate / discount, GST, freight, round-off and net receivable.
 * Saving takes the goods out of stock – from the store each item is kept in (where its purchase entry put it).
 */
export const SALES_PAYMENT_MODES = ['CASH', 'CREDIT', 'UPI', 'CARD', 'BANK_TRANSFER'] as const;
/** Stores goods can be sold from (must be real stock locations). */
export const SALES_GODOWNS = ['FINISHED_GOODS_STORE', 'SPARE_PARTS_STORE', 'RAW_MATERIAL_STORE'] as const;

export type CustomerInput = {
  code?: string;
  name: string;
  gstin?: string;
  state_code: string;
  address?: string;
  pincode?: string;
  phone: string;
  email?: string;
  contact_person?: string;
};

export type SalesInvoiceInput = {
  date?: string;
  customer_id: number;
  order_no?: string;
  order_date?: string | null;
  reverse_charge?: boolean;
  payment_mode: (typeof SALES_PAYMENT_MODES)[number];
  /** GSTIN for this bill. Left out → the customer's GSTIN; empty → not registered. */
  customer_gstin?: string | null;
  /** Optional: sell everything from this one store. Left out → each item goes out of its own store. */
  godown?: (typeof SALES_GODOWNS)[number];
  cess?: number;
  discount?: number;
  freight?: number;
  tcs?: number;
  notes?: string;
  created_by?: string;
  /** true (default) = with GST tax invoice; false = without GST sales bill (no tax charged) */
  gst_bill?: boolean;
  /** The estimate this sale was made from (marked CONVERTED) */
  estimate_id?: number | null;
  lines: Array<{
    product_id: number;
    description?: string;
    /** Batch picked from stock (from the purchase entries). null/'' = items bought without a batch no. */
    batch_no?: string | null;
    qty: number;
    mrp?: number;
    rate: number;
    disc_pct?: number;
    disc_amt?: number | null;
    gst_rate?: number;
  }>;
};

export function migrateSales(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      gstin TEXT,
      state_code TEXT NOT NULL,
      address TEXT,
      pincode TEXT,
      phone TEXT NOT NULL,
      email TEXT,
      contact_person TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sales_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      order_no TEXT,
      order_date TEXT,
      invoice_type TEXT NOT NULL CHECK (invoice_type IN ('INTRA_STATE','INTER_STATE')),
      reverse_charge INTEGER NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL CHECK (payment_mode IN ('CASH','CREDIT','UPI','CARD','BANK_TRANSFER')),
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
      net_receivable REAL NOT NULL,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sales_invoice_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id) ON DELETE CASCADE,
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
    CREATE INDEX IF NOT EXISTS idx_sales_invoices_customer ON sales_invoices(customer_id);
  `);
  // GSTIN printed on this bill (typed/changed in Sales Entry). NULL = older bill → use the customer's GSTIN; '' = unregistered.
  const cols = new Set((db.prepare(`PRAGMA table_info(sales_invoices)`).all() as any[]).map((c) => c.name));
  if (!cols.has('bill_gstin')) db.exec(`ALTER TABLE sales_invoices ADD COLUMN bill_gstin TEXT`);
  // Bill type: 1 = with GST (tax invoice, SI/…), 0 = without GST (sales bill, SB/…)
  if (!cols.has('gst_bill')) db.exec(`ALTER TABLE sales_invoices ADD COLUMN gst_bill INTEGER NOT NULL DEFAULT 1`);
  // Made from an estimate (EST/…)
  if (!cols.has('estimate_id')) db.exec(`ALTER TABLE sales_invoices ADD COLUMN estimate_id INTEGER`);
  const lcols = new Set((db.prepare(`PRAGMA table_info(sales_invoice_lines)`).all() as any[]).map((c) => c.name));
  if (!lcols.has('batch_no')) db.exec(`ALTER TABLE sales_invoice_lines ADD COLUMN batch_no TEXT`);
  if (!lcols.has('expiry_date')) db.exec(`ALTER TABLE sales_invoice_lines ADD COLUMN expiry_date TEXT`);
  // Expiry is a month now: move any older full dates to the last day of their month
  db.exec(`UPDATE sales_invoice_lines SET expiry_date = ${SQL_END_OF_MONTH('expiry_date')} WHERE expiry_date IS NOT NULL AND expiry_date <> ${SQL_END_OF_MONTH('expiry_date')}`);
}

/**
 * Stock by batch, worked out from the purchase entries (what came in per batch) minus the sales of that batch.
 * Items bought without a batch no. are grouped as batch '' ("No batch").
 */
export function listBatches(db: Db, productId?: number) {
  const rows = db.prepare(
    `SELECT l.product_id, COALESCE(l.batch_no, '') AS batch_no, MAX(l.expiry_date) AS expiry_date,
            SUM(CASE WHEN e.receipt_status = 'PENDING' THEN 0 WHEN rl.id IS NOT NULL THEN rl.received_qty ELSE l.qty END) AS qty_in,
            (SELECT l2.mrp FROM purchase_entry_lines l2 WHERE l2.product_id = l.product_id AND COALESCE(l2.batch_no, '') = COALESCE(l.batch_no, '')
              ORDER BY l2.id DESC LIMIT 1) AS mrp,
            MIN(e.date) AS first_purchase
     FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id
     LEFT JOIN purchase_receipt_lines rl ON rl.pe_line_id = l.id
     WHERE (? IS NULL OR l.product_id = ?)
     GROUP BY l.product_id, COALESCE(l.batch_no, '')
     ORDER BY l.product_id, MAX(l.expiry_date) IS NULL, MAX(l.expiry_date), MIN(e.date)`,
  ).all(productId ?? null, productId ?? null) as any[];
  const sold = db.prepare(`SELECT COALESCE(SUM(qty), 0) AS n FROM sales_invoice_lines WHERE product_id = ? AND COALESCE(batch_no, '') = ?`);
  // Good goods returned by customers go back into their batch (damaged returns do not)
  const hasReturns = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sales_return_lines'`).get();
  const back = hasReturns
    ? db.prepare(`SELECT COALESCE(SUM(qty), 0) AS n FROM sales_return_lines WHERE product_id = ? AND COALESCE(batch_no, '') = ? AND condition = 'GOOD'`)
    : null;
  return rows.map((r) => {
    const qtySold = (sold.get(r.product_id, r.batch_no) as any).n - (back ? (back.get(r.product_id, r.batch_no) as any).n : 0);
    return { ...r, qty_sold: qtySold, qty_left: Math.round((r.qty_in - qtySold) * 1000) / 1000 };
  });
}

const clean = (s?: string | null) => {
  const t = (s ?? '').trim();
  return t === '' ? null : t;
};

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------
function nextCustomerCode(db: Db): string {
  const rows = db.prepare(`SELECT code FROM customers WHERE code LIKE 'CUST-%'`).all() as Array<{ code: string }>;
  const max = rows.reduce((m, r) => Math.max(m, Number(/^CUST-(\d+)$/.exec(r.code)?.[1] ?? 0)), 0);
  return `CUST-${String(max + 1).padStart(3, '0')}`;
}

export function createCustomer(db: Db, input: CustomerInput) {
  const name = input.name.trim();
  if (name.length < 2) throw new AppError(400, 'NAME_REQUIRED', 'Enter the customer name.');
  if (!/^[0-9]{2}$/.test(input.state_code)) throw new AppError(400, 'INVALID_STATE', 'Select the customer state.');
  const phone = clean(input.phone);
  if (!phone) throw new AppError(400, 'PHONE_REQUIRED', 'Enter the customer phone number.');
  if (!/^[+0-9 ()-]{7,20}$/.test(phone)) throw new AppError(400, 'INVALID_PHONE', 'Phone number can have only digits, spaces, +, - and brackets.');
  const gstin = clean(input.gstin)?.toUpperCase() ?? null;
  if (gstin) {
    const v = validateGstin(gstin);
    if (!v.valid) throw new AppError(400, 'INVALID_GSTIN', v.reason!);
    if (v.stateCode !== input.state_code) throw new AppError(400, 'STATE_GSTIN_MISMATCH', `GSTIN state code (${v.stateCode}) does not match the customer state (${input.state_code}).`);
  }
  const pincode = clean(input.pincode);
  if (pincode && !/^[1-9][0-9]{5}$/.test(pincode)) throw new AppError(400, 'INVALID_PINCODE', 'PIN code must be 6 digits.');
  const email = clean(input.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(400, 'INVALID_EMAIL', 'Email address is not valid.');

  return withTx(db, () => {
    const code = clean(input.code)?.toUpperCase() ?? nextCustomerCode(db);
    if (db.prepare(`SELECT 1 FROM customers WHERE code = ?`).get(code)) throw new AppError(409, 'DUPLICATE_CODE', `Customer code ${code} already exists.`);
    if (gstin) {
      const dup = db.prepare(`SELECT name FROM customers WHERE gstin = ?`).get(gstin) as any;
      if (dup) throw new AppError(409, 'DUPLICATE_GSTIN', `GSTIN ${gstin} is already saved for customer ${dup.name}.`);
    }
    const r = db.prepare(
      `INSERT INTO customers (code, name, gstin, state_code, address, pincode, phone, email, contact_person) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(code, name, gstin, input.state_code, clean(input.address), pincode, phone, email, clean(input.contact_person));
    const id = Number(r.lastInsertRowid);
    logAudit(db, 'SALES', 'CREATE_CUSTOMER', 'customer', id, `Customer ${name} (${code}) added.`);
    return db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
  });
}

export function listCustomers(db: Db) {
  return db.prepare(
    `SELECT c.*, COALESCE((SELECT SUM(net_receivable) FROM sales_invoices s WHERE s.customer_id = c.id AND s.payment_mode = 'CREDIT'), 0)
            - COALESCE((SELECT SUM(total) FROM sales_returns r WHERE r.customer_id = c.id AND r.refund_mode = 'ADJUST'), 0) AS balance
     FROM customers c WHERE c.is_active = 1 ORDER BY c.name`,
  ).all();
}

/** Customer account balance = unpaid credit sales (Dr.). */
export function customerBalance(db: Db, customerId: number): number {
  const r = db.prepare(
    `SELECT COALESCE((SELECT SUM(net_receivable) FROM sales_invoices WHERE customer_id = ? AND payment_mode = 'CREDIT'), 0)
          - COALESCE((SELECT SUM(total) FROM sales_returns WHERE customer_id = ? AND refund_mode = 'ADJUST'), 0) AS n`,
  ).get(customerId, customerId) as any;
  return Math.round(r.n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Sales entry
// ---------------------------------------------------------------------------
export function createSalesInvoice(db: Db, input: SalesInvoiceInput) {
  return withTx(db, () => {
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ? AND is_active = 1`).get(input.customer_id) as any;
    if (!customer) throw new AppError(400, 'INVALID_CUSTOMER', 'Select the customer.');
    const date = input.date || todayISO();
    if (date > todayISO()) throw new AppError(400, 'FUTURE_DATE', 'Invoice date cannot be in the future.');
    const orderDate = clean(input.order_date ?? null);
    // GSTIN on this bill: typed in Sales Entry (checked) or the customer's own
    let billGstin: string = customer.gstin ?? '';
    if (input.customer_gstin !== undefined) {
      billGstin = (input.customer_gstin ?? '').trim().toUpperCase();
      if (billGstin) {
        const g = validateGstin(billGstin);
        if (!g.valid) throw new AppError(400, 'INVALID_GSTIN', `GSTIN: ${g.reason}`);
        if (g.stateCode !== customer.state_code) {
          throw new AppError(400, 'STATE_GSTIN_MISMATCH', `GSTIN state code (${g.stateCode}) does not match ${customer.name}'s state (${customer.state_code}).`);
        }
      }
    }
    if (orderDate && orderDate > date) throw new AppError(400, 'ORDER_DATE_AFTER_INVOICE', 'Customer order date cannot be after the invoice date.');
    if (input.godown != null && !(SALES_GODOWNS as readonly string[]).includes(input.godown)) throw new AppError(400, 'INVALID_GODOWN', 'Choose the store the goods go out from.');
    if (!input.lines.length) throw new AppError(400, 'NO_ITEMS', 'Add at least one item.');

    const products = input.lines.map((l, i) => {
      const p = db.prepare(`SELECT * FROM products WHERE id = ?`).get(l.product_id) as any;
      if (!p) throw new AppError(400, 'INVALID_PRODUCT', `Row ${i + 1}: item not found.`);
      return p;
    });

    // Goods are sold from the warehouses (not from RECEIVING – those are not checked yet – nor the damaged area):
    // the item's own store first, then the other warehouses. One store can be forced with `godown`.
    const SELLABLE: StoreLocation[] = ['FINISHED_GOODS_STORE', 'RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'WIP_LINE'];
    const storesFor = (p: any): StoreLocation[] => {
      if (input.godown) return [input.godown];
      const own = targetStoreForCategory(p.category);
      return [own, ...SELLABLE.filter((s) => s !== own)];
    };
    const bal = new Map<string, number>();
    const haveIn = (pid: number, store: StoreLocation) => {
      const k = `${pid}|${store}`;
      if (!bal.has(k)) bal.set(k, (db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(pid, store) as any)?.qty ?? 0);
      return bal.get(k)!;
    };
    // Enough stock for every item (rows of the same item added together)
    const need = new Map<number, { p: any; qty: number }>();
    input.lines.forEach((l, i) => need.set(products[i].id, { p: products[i], qty: (need.get(products[i].id)?.qty ?? 0) + l.qty }));
    for (const { p, qty } of need.values()) {
      const have = Math.round(storesFor(p).reduce((s, st) => s + haveIn(p.id, st), 0) * 1000) / 1000;
      if (have + 1e-9 < qty) {
        const where = input.godown ? `in ${input.godown.replace(/_/g, ' ').toLowerCase()}` : 'in the warehouses';
        throw new AppError(422, 'INSUFFICIENT_STOCK', `Not enough ${p.name} ${where}: available ${have} ${p.unit}, on this bill ${qty} ${p.unit}.`);
      }
    }
    // Plan which store each row's quantity comes out of
    const takes = input.lines.map((l, i) => {
      const out: Array<{ store: StoreLocation; qty: number }> = [];
      let left = l.qty;
      for (const st of storesFor(products[i])) {
        if (left <= 1e-9) break;
        const k = `${products[i].id}|${st}`;
        const q = Math.min(left, haveIn(products[i].id, st));
        if (q > 1e-9) { out.push({ store: st, qty: q }); bal.set(k, haveIn(products[i].id, st) - q); left -= q; }
      }
      return out;
    });
    // Batch picked → that batch must have enough left and must not be expired on the invoice date
    const batchOf = (l: { batch_no?: string | null }) => (l.batch_no ?? '').trim();
    const batches = new Map(listBatches(db).map((b) => [`${b.product_id}|${b.batch_no}`, b]));
    const perBatch = new Map<string, { p: any; batch: string; qty: number }>();
    input.lines.forEach((l, i) => {
      if (!batchOf(l)) return;
      const key = `${products[i].id}|${batchOf(l)}`;
      perBatch.set(key, { p: products[i], batch: batchOf(l), qty: (perBatch.get(key)?.qty ?? 0) + l.qty });
    });
    for (const [key, { p, batch, qty }] of perBatch) {
      const b = batches.get(key);
      if (!b) throw new AppError(400, 'INVALID_BATCH', `${p.name}: batch ${batch} was not bought in any purchase entry.`);
      if (b.expiry_date && b.expiry_date <= date) throw new AppError(422, 'BATCH_EXPIRED', `${p.name} batch ${batch} expired (${expiryText(b.expiry_date)}) – it cannot be sold.`);
      if (b.qty_left + 1e-9 < qty) throw new AppError(422, 'INSUFFICIENT_STOCK', `Not enough ${p.name} in batch ${batch}: available ${b.qty_left} ${p.unit}, on this bill ${qty} ${p.unit}.`);
    }
    const usedStores = [...new Set(takes.flat().map((t) => t.store))];
    const godown = usedStores.length === 1 ? usedStores[0] : 'MULTIPLE';

    const gstBill = input.gst_bill !== false;
    // Estimate → sale: the estimate must be open and for this customer
    let estimate: any = null;
    if (input.estimate_id) {
      estimate = db.prepare(`SELECT * FROM sales_estimates WHERE id = ?`).get(input.estimate_id);
      if (!estimate) throw new AppError(404, 'NOT_FOUND', 'Estimate not found.');
      if (estimate.status !== 'OPEN') throw new AppError(409, 'ESTIMATE_CLOSED', `Estimate ${estimate.number} is already ${String(estimate.status).toLowerCase()}.`);
      if (estimate.customer_id !== customer.id) throw new AppError(400, 'ESTIMATE_CUSTOMER', `Estimate ${estimate.number} is for another customer.`);
    }
    const interState = customer.state_code !== COMPANY_STATE_CODE;
    const calcLines = input.lines.map((l, i) => ({
      qty: l.qty, rate: l.rate, gst_rate: gstBill ? (l.gst_rate ?? products[i].gst_rate) : 0, disc_pct: l.disc_pct ?? 0, disc_amt: l.disc_amt ?? null,
    }));
    const t = calcPurchase({ lines: calcLines, inter_state: interState, cess: gstBill ? input.cess : 0, discount: input.discount, freight: input.freight, tcs: input.tcs });
    t.lines.forEach((c, i) => {
      if (c.disc_amt > c.gross) throw new AppError(400, 'DISCOUNT_TOO_HIGH', `Row ${i + 1}: discount is more than the amount.`);
    });
    if (t.before_round < 0) throw new AppError(400, 'DISCOUNT_TOO_HIGH', 'Bill discount is more than the bill amount.');
    if (t.invoice_value <= 0) throw new AppError(400, 'ZERO_INVOICE', 'Invoice value must be more than ₹0 – enter the MRP.');

    const number = nextSeqFor(db, 'sales_invoices', gstBill ? 'SI' : 'SB', date);
    const r = db.prepare(
      `INSERT INTO sales_invoices (number, date, customer_id, order_no, order_date, invoice_type, reverse_charge, payment_mode, godown,
         taxable_amount, cgst, sgst, igst, cess, discount, freight, round_off, invoice_value, tcs, net_receivable, notes, created_by, bill_gstin, gst_bill, estimate_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      number, date, customer.id, clean(input.order_no), orderDate, interState ? 'INTER_STATE' : 'INTRA_STATE',
      input.reverse_charge ? 1 : 0, input.payment_mode, godown,
      t.taxable_amount, t.cgst, t.sgst, t.igst, t.cess, t.discount, t.freight, t.round_off, t.invoice_value, t.tcs, t.net_payable,
      clean(input.notes), clean(input.created_by), billGstin, gstBill ? 1 : 0, estimate?.id ?? null,
    );
    const id = Number(r.lastInsertRowid);
    if (estimate) {
      db.prepare(`UPDATE sales_estimates SET status = 'CONVERTED', invoice_id = ? WHERE id = ?`).run(id, estimate.id);
      logAudit(db, 'SALES', 'CONVERT_ESTIMATE', 'sales_estimate', estimate.id, `Estimate ${estimate.number} converted to sale ${number}.`);
    }
    // Customer had no GSTIN on file → keep the one typed on this bill for next time
    if (billGstin && !customer.gstin) {
      db.prepare(`UPDATE customers SET gstin = ? WHERE id = ?`).run(billGstin, customer.id);
      logAudit(db, 'SALES', 'UPDATE_CUSTOMER_GSTIN', 'customer', customer.id, `GSTIN ${billGstin} added to ${customer.name} from sales invoice ${number}.`);
    }
    const ins = db.prepare(
      `INSERT INTO sales_invoice_lines (invoice_id, line_no, product_id, description, unit, qty, mrp, rate, disc_pct, disc_amt, taxable, gst_rate, cgst, sgst, igst, batch_no, expiry_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    input.lines.forEach((l, i) => {
      const c = t.lines[i];
      const p = products[i];
      const discPct = c.gross > 0 ? Math.round((c.disc_amt / c.gross) * 10000) / 100 : 0;
      ins.run(id, i + 1, p.id, clean(l.description) ?? p.name, p.unit, l.qty, l.mrp ?? 0, l.rate, discPct, c.disc_amt, c.taxable, calcLines[i].gst_rate, c.cgst, c.sgst, c.igst,
        batchOf(l) || null, batchOf(l) ? (batches.get(`${p.id}|${batchOf(l)}`)?.expiry_date ?? null) : null);
      for (const tk of takes[i]) {
        adjustStock(db, {
          productId: p.id, store: tk.store, delta: -tk.qty, movementType: 'SALE',
          refType: 'sales_invoice', refId: id, refNumber: number, notes: `Sold to ${customer.name}`,
        });
      }
    });
    logAudit(db, 'SALES', 'CREATE_SALES_INVOICE', 'sales_invoice', id,
      `${number}${gstBill ? '' : ' (without GST)'}: sold to ${customer.name} – net receivable ₹${t.net_payable} (${input.payment_mode.replace('_', ' ').toLowerCase()}).`);
    return getSalesInvoice(db, id);
  });
}

export function getSalesInvoice(db: Db, id: number) {
  const s = db.prepare(
    `SELECT s.*, c.code AS customer_code, c.name AS customer_name, COALESCE(s.bill_gstin, c.gstin) AS customer_gstin, c.address AS customer_address,
            c.pincode AS customer_pincode, c.state_code AS customer_state_code, c.phone AS customer_phone, c.email AS customer_email
     FROM sales_invoices s JOIN customers c ON c.id = s.customer_id WHERE s.id = ?`,
  ).get(id) as any;
  if (!s) throw new AppError(404, 'NOT_FOUND', 'Sales invoice not found.');
  s.reverse_charge = !!s.reverse_charge;
  s.lines = db.prepare(
    `SELECT l.*, p.sku AS item_code, p.hsn_code FROM sales_invoice_lines l JOIN products p ON p.id = l.product_id WHERE l.invoice_id = ? ORDER BY l.line_no`,
  ).all(id);
  return s;
}

export function listSalesInvoices(db: Db) {
  return db.prepare(
    `SELECT s.id, s.number, s.date, s.payment_mode, s.godown, s.net_receivable, s.invoice_type, s.gst_bill, s.taxable_amount, s.cgst, s.sgst, s.igst, s.customer_id,
            c.name AS customer_name, c.code AS customer_code, s.estimate_id,
            COALESCE((SELECT SUM(r.total) FROM sales_returns r WHERE r.invoice_id = s.id), 0) AS returned,
            (SELECT COUNT(*) FROM sales_invoice_lines l WHERE l.invoice_id = s.id) AS items
     FROM sales_invoices s JOIN customers c ON c.id = s.customer_id ORDER BY s.id DESC`,
  ).all();
}
