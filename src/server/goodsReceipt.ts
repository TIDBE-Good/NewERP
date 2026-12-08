import type { Db, StoreLocation } from './db.js';
import { AppError, fyLabel, todayISO } from './validators.js';
import { adjustStock, logAudit, targetStoreForCategory, withTx } from './workflow.js';

/**
 * 2A. Receive Goods (GRN) – by supplier.
 * Every purchase entry's products wait here for verification until a GRN is made for them.
 * New bills keep their goods in RECEIVING until then; bills saved before this step already put them in their store.
 * Verifying sends the approved (good) quantity to the chosen warehouse and the damaged quantity to the damaged items area;
 * anything not arrived is short and leaves stock.
 */
export const WAREHOUSES = ['RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'FINISHED_GOODS_STORE', 'WIP_LINE'] as const;
export type Warehouse = (typeof WAREHOUSES)[number];

export type ReceiptInput = {
  vendor_id: number;
  date?: string;
  notes?: string;
  created_by?: string;
  lines: Array<{ pe_line_id: number; received_qty: number; damaged_qty?: number; store: Warehouse }>;
};

const STORE_NAME: Record<string, string> = {
  RECEIVING: 'Receiving', RAW_MATERIAL_STORE: 'Raw Material Store', SPARE_PARTS_STORE: 'Spare Parts Store',
  FINISHED_GOODS_STORE: 'Finished Goods Store', WIP_LINE: 'Production line',
};

export function migrateGoodsReceipts(db: Db): void {
  const has = (t: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
  // First version was one GRN per purchase entry; now one GRN per supplier delivery. Rebuild only while still empty.
  if (has('purchase_receipts')) {
    const cols = new Set((db.prepare(`PRAGMA table_info(purchase_receipts)`).all() as any[]).map((c) => c.name));
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM purchase_receipts`).get() as any).n;
    if (cols.has('purchase_entry_id') && n === 0) db.exec(`DROP TABLE IF EXISTS purchase_receipt_lines; DROP TABLE purchase_receipts;`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      date TEXT NOT NULL,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS purchase_receipt_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_id INTEGER NOT NULL REFERENCES purchase_receipts(id) ON DELETE CASCADE,
      entry_id INTEGER NOT NULL REFERENCES purchase_entries(id),
      pe_line_id INTEGER NOT NULL UNIQUE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_no TEXT,
      billed_qty REAL NOT NULL,
      received_qty REAL NOT NULL CHECK (received_qty >= 0),
      damaged_qty REAL NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
      short_qty REAL NOT NULL DEFAULT 0 CHECK (short_qty >= 0),
      store TEXT NOT NULL
    );
  `);
  // receipt_status: PENDING = goods held in RECEIVING; RECEIVED = goods in a store (older bills, or after a GRN)
  const cols = new Set((db.prepare(`PRAGMA table_info(purchase_entries)`).all() as any[]).map((c) => c.name));
  if (!cols.has('receipt_status')) db.exec(`ALTER TABLE purchase_entries ADD COLUMN receipt_status TEXT NOT NULL DEFAULT 'RECEIVED'`);
}

/** A purchase entry is verified once its products are on a GRN. */
export function entryVerified(db: Db, entryId: number): string | null {
  const r = db.prepare(`SELECT r.number FROM purchase_receipt_lines rl JOIN purchase_receipts r ON r.id = rl.receipt_id WHERE rl.entry_id = ? LIMIT 1`).get(entryId) as any;
  return r?.number ?? null;
}

/** GRN numbers continue after the older PO deliveries (GRN/26-27/0002, …). */
function nextGrnNumber(db: Db): string {
  const n = (db.prepare(`SELECT (SELECT COUNT(*) FROM grns) + (SELECT COUNT(*) FROM purchase_receipts) AS n`).get() as any).n;
  return `GRN/${fyLabel(todayISO())}/${String(n + 1).padStart(4, '0')}`;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

const WAITING_LINES = `
  SELECT l.id, l.entry_id, l.line_no, l.product_id, l.description, l.unit, l.qty, l.batch_no, l.expiry_date,
         p.sku AS item_code, p.name AS product_name, p.category,
         e.number AS pe_number, e.invoice_no, e.invoice_date, e.date AS pe_date, e.receipt_status, e.vendor_id, v.name AS vendor_name
  FROM purchase_entry_lines l
  JOIN purchase_entries e ON e.id = l.entry_id
  JOIN products p ON p.id = l.product_id
  JOIN vendors v ON v.id = e.vendor_id
  WHERE NOT EXISTS (SELECT 1 FROM purchase_receipt_lines rl WHERE rl.entry_id = e.id)`;

/** Suppliers with products from purchase entries still waiting for verification – with those products. */
export function pendingReceipts(db: Db) {
  const rows = db.prepare(`${WAITING_LINES} ORDER BY v.name, e.id, l.line_no`).all() as any[];
  const map = new Map<number, any>();
  for (const l of rows) {
    const v = map.get(l.vendor_id) ?? { vendor_id: l.vendor_id, vendor_name: l.vendor_name, lines: [] as any[] };
    v.lines.push({ ...l, default_store: targetStoreForCategory(l.category) });
    map.set(l.vendor_id, v);
  }
  return [...map.values()];
}

export function listReceipts(db: Db) {
  const rows = db.prepare(
    `SELECT r.*, v.name AS vendor_name FROM purchase_receipts r JOIN vendors v ON v.id = r.vendor_id ORDER BY r.id DESC`,
  ).all() as any[];
  const lines = db.prepare(
    `SELECT rl.*, p.name AS product_name, p.sku AS item_code, p.unit, e.number AS pe_number, e.invoice_no
     FROM purchase_receipt_lines rl JOIN products p ON p.id = rl.product_id JOIN purchase_entries e ON e.id = rl.entry_id
     WHERE rl.receipt_id = ? ORDER BY rl.entry_id, rl.id`,
  );
  return rows.map((r) => {
    const ls = lines.all(r.id) as any[];
    return { ...r, lines: ls, pe_numbers: [...new Set(ls.map((l) => l.pe_number))].join(', '), invoice_nos: [...new Set(ls.map((l) => l.invoice_no))].join(', ') };
  });
}

export function receiveGoods(db: Db, input: ReceiptInput) {
  return withTx(db, () => {
    const vendor = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(input.vendor_id) as any;
    if (!vendor) throw new AppError(400, 'INVALID_VENDOR', 'Choose the supplier.');
    const waiting = db.prepare(`${WAITING_LINES} AND e.vendor_id = ? ORDER BY e.id, l.line_no`).all(vendor.id) as any[];
    if (!waiting.length) throw new AppError(409, 'NOTHING_WAITING', `No products from ${vendor.name} are waiting for verification.`);
    const date = input.date || todayISO();
    if (date > todayISO()) throw new AppError(400, 'FUTURE_DATE', 'Received date cannot be in the future.');

    const given = new Map<number, ReceiptInput['lines'][number]>();
    for (const l of input.lines) {
      if (given.has(l.pe_line_id)) throw new AppError(400, 'DUPLICATE_LINE', 'Each product can be verified only once.');
      if (!waiting.some((w) => w.id === l.pe_line_id)) throw new AppError(400, 'NOT_WAITING', `That product is not waiting from ${vendor.name} (already verified or from another supplier).`);
      given.set(l.pe_line_id, l);
    }
    // A bill is verified as a whole: every product of each bill touched must be marked
    const entries = new Set(input.lines.map((l) => waiting.find((w) => w.id === l.pe_line_id)!.entry_id));
    const missing = waiting.find((w) => entries.has(w.entry_id) && !given.has(w.id));
    if (missing) throw new AppError(400, 'LINE_NOT_CHECKED', `Mark ${missing.product_name} (${missing.pe_number}) as arrived or not arrived too.`);
    for (const w of waiting.filter((x) => entries.has(x.entry_id))) {
      if (date < w.pe_date) throw new AppError(400, 'RECEIPT_BEFORE_PURCHASE', `Goods cannot be received before the purchase date of ${w.pe_number}.`);
    }

    const number = nextGrnNumber(db);
    const r = db.prepare(`INSERT INTO purchase_receipts (number, vendor_id, date, notes, created_by) VALUES (?, ?, ?, ?, ?)`)
      .run(number, vendor.id, date, (input.notes ?? '').trim() || null, (input.created_by ?? '').trim() || null);
    const id = Number(r.lastInsertRowid);
    const ins = db.prepare(
      `INSERT INTO purchase_receipt_lines (receipt_id, entry_id, pe_line_id, product_id, batch_no, billed_qty, received_qty, damaged_qty, short_qty, store) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const notes: string[] = [];
    const ref = { refType: 'purchase_receipt', refId: id, refNumber: number };
    for (const w of waiting.filter((x) => given.has(x.id))) {
      const g = given.get(w.id)!;
      const good = g.received_qty;
      const damaged = g.damaged_qty ?? 0;
      if (!(WAREHOUSES as readonly string[]).includes(g.store)) throw new AppError(400, 'INVALID_STORE', `${w.product_name}: choose the warehouse.`);
      if (good + damaged > w.qty + 1e-9) {
        throw new AppError(400, 'MORE_THAN_BILLED', `${w.product_name} (${w.pe_number}): approved ${good} + damaged ${damaged} is more than the ${w.qty} on the bill.`);
      }
      const short = r3(w.qty - good - damaged);
      ins.run(id, w.entry_id, w.id, w.product_id, w.batch_no, w.qty, good, damaged, short, g.store);
      // Out of where the bill put it (Receiving for new bills, the item's store for older ones) …
      const from: StoreLocation = w.receipt_status === 'PENDING' ? 'RECEIVING' : targetStoreForCategory(w.category);
      try {
        adjustStock(db, { productId: w.product_id, store: from, delta: -w.qty, movementType: 'GRN_CHECKED', ...ref, notes: `Verified against ${w.pe_number}` });
      } catch (e: any) {
        if (e?.code === 'INSUFFICIENT_STOCK') {
          const have = (db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(w.product_id, from) as any)?.qty ?? 0;
          throw new AppError(422, 'STOCK_ALREADY_USED', `${w.product_name} (${w.pe_number}): only ${have} left in ${STORE_NAME[from] ?? from} – some of this bill was already sold or moved, so it cannot be verified now.`);
        }
        throw e;
      }
      // … approved goods into the chosen warehouse, damaged ones aside; short ones never came
      if (good > 0) adjustStock(db, { productId: w.product_id, store: g.store as StoreLocation, delta: good, movementType: 'GRN_ACCEPTED', ...ref, notes: `${w.pe_number} – ${vendor.name}${w.batch_no ? ` · batch ${w.batch_no}` : ''}` });
      if (damaged > 0) adjustStock(db, { productId: w.product_id, store: 'DAMAGED_HOLD', delta: damaged, movementType: 'GRN_DAMAGED', ...ref, notes: `Damaged on arrival – ${w.pe_number}` });
      if (good === 0 && damaged === 0) notes.push(`${w.product_name}: not arrived`);
      else if (damaged > 0 || short > 0) notes.push(`${w.product_name}: ${short > 0 ? `${short} short` : ''}${short > 0 && damaged > 0 ? ', ' : ''}${damaged > 0 ? `${damaged} damaged` : ''}`);
    }
    const upd = db.prepare(`UPDATE purchase_entries SET receipt_status = 'RECEIVED' WHERE id = ?`);
    for (const e of entries) upd.run(e);
    const pes = [...new Set(waiting.filter((w) => entries.has(w.entry_id)).map((w) => w.pe_number))].join(', ');
    logAudit(db, 'INVENTORY_CATEGORIZATION', 'RECEIVE_PURCHASE_ENTRY', 'purchase_receipt', id,
      `${number}: ${vendor.name} goods verified (${pes}) and sent to the warehouse${notes.length ? ` – ${notes.join('; ')}` : ' – all products as billed'}.`);
    return listReceipts(db).find((x) => x.id === id);
  });
}
