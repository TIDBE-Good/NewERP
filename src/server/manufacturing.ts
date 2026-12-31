import type { Db, StoreLocation } from './db.js';
import { adjustStock, logAudit, nextSeqFor, targetStoreForCategory, withTx } from './workflow.js';
import { AppError, fyLabel, round2, todayISO } from './validators.js';
import { costRates } from './salesBook.js';
import { currentActor } from './context.js';
import { calcJournal, calcMfgBill, MFG_GST_RATES } from '../shared/mfgCalc.js';

/**
 * Production – Manufacturing Journal ("Manufacture of Materials").
 *  - Product to make + qty + godown it goes into (optionally from a saved BOM).
 *  - Components (consumption): item, godown, qty, rate → stock goes OUT of that godown.
 *  - Co-product / by-product / scrap: item, godown, % of cost allocation, qty → stock comes IN.
 *  - Additional costs (labour, power, service …): a % of the component cost or a fixed amount.
 *  - Effective cost = components + additional; by-products take their % of it;
 *    the rest is the primary item's cost → effective rate per unit of the product made.
 * Number series MJ/FY/0001. Every journal is in the stock ledger and the daily report.
 */

/** Godowns a component can be taken from / a product put into. */
export const MFG_STORES: StoreLocation[] = ['RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'WIP_LINE', 'FINISHED_GOODS_STORE', 'QUARANTINE', 'DAMAGED_HOLD'];
/** Usable stock for production (not quarantine / damaged). */
const TAKE_FROM: StoreLocation[] = ['RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'WIP_LINE', 'FINISHED_GOODS_STORE'];

export function migrateManufacturing(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mfg_boms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      base_qty REAL NOT NULL CHECK (base_qty > 0),
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS mfg_bom_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bom_id INTEGER NOT NULL REFERENCES mfg_boms(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      store TEXT NOT NULL,
      qty REAL NOT NULL CHECK (qty > 0)
    );
    CREATE TABLE IF NOT EXISTS mfg_journals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id),
      bom_id INTEGER REFERENCES mfg_boms(id),
      store TEXT NOT NULL,
      qty REAL NOT NULL CHECK (qty > 0),
      components_cost REAL NOT NULL DEFAULT 0,
      additional_cost REAL NOT NULL DEFAULT 0,
      effective_cost REAL NOT NULL DEFAULT 0,
      byproduct_cost REAL NOT NULL DEFAULT 0,
      primary_cost REAL NOT NULL DEFAULT 0,
      rate REAL NOT NULL DEFAULT 0,
      narration TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS mfg_journal_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      journal_id INTEGER NOT NULL REFERENCES mfg_journals(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('COMPONENT','BYPRODUCT')),
      line_no INTEGER NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id),
      store TEXT NOT NULL,
      qty REAL NOT NULL CHECK (qty > 0),
      cost_pct REAL NOT NULL DEFAULT 0,
      rate REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mfg_journal_costs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      journal_id INTEGER NOT NULL REFERENCES mfg_journals(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      description TEXT NOT NULL,
      pct REAL,
      amount REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_mfg_journals_date ON mfg_journals(date);
  `);
  // Price quoted per unit of the product (to see the profit against the raw material cost)
  const cols = new Set((db.prepare(`PRAGMA table_info(mfg_journals)`).all() as any[]).map((c) => c.name));
  if (!cols.has('quote_price')) db.exec(`ALTER TABLE mfg_journals ADD COLUMN quote_price REAL`);
  // Price to quote as a total amount for the whole quantity (quote_price = total ÷ quantity)
  if (!cols.has('quote_total')) db.exec(`ALTER TABLE mfg_journals ADD COLUMN quote_total REAL`);
  db.exec(`UPDATE mfg_journals SET quote_total = ROUND(quote_price * qty, 2) WHERE quote_total IS NULL AND quote_price IS NOT NULL`);
  // Bill: overall discount (before GST) and GST per raw material
  const addCol = (table: string, col: string, def: string) => {
    const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name));
    if (!have.has(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addCol('mfg_journals', 'discount_type', `TEXT NOT NULL DEFAULT 'AMT'`);
  addCol('mfg_journals', 'discount_value', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journals', 'discount_amount', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journals', 'taxable_value', 'REAL');
  addCol('mfg_journals', 'cgst', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journals', 'sgst', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journals', 'gst_amount', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journals', 'total_amount', 'REAL');
  addCol('mfg_journal_lines', 'gst_rate', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journal_lines', 'disc_pct', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journal_lines', 'line_discount', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journals', 'line_discount', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journal_lines', 'discount', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journal_lines', 'taxable', 'REAL');
  addCol('mfg_journal_lines', 'cgst', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journal_lines', 'sgst', 'REAL NOT NULL DEFAULT 0');
  addCol('mfg_journal_lines', 'gst_amount', 'REAL NOT NULL DEFAULT 0');
  // older productions (no bill yet): taxable = amount, total = raw material cost
  db.exec(`UPDATE mfg_journal_lines SET taxable = amount WHERE taxable IS NULL`);
  db.exec(`UPDATE mfg_journals SET taxable_value = components_cost, total_amount = components_cost WHERE taxable_value IS NULL`);
}

export type MfgInput = {
  date?: string;
  product_id: number;
  /** Empty → the product's usual store */
  store?: string;
  qty: number;
  /** Price quoted per unit of the product */
  quote_price?: number | null;
  /** Price to quote for the whole quantity (wins over quote_price) */
  quote_total?: number | null;
  bom_id?: number | null;
  narration?: string | null;
  /** store empty → taken from wherever the raw material is in stock */
  /** gst_rate empty → the raw material's own GST rate */
  components: Array<{ product_id: number; store?: string; qty: number; rate: number; gst_rate?: number | null; disc_pct?: number | null }>;
  /** Overall discount, taken before GST: a % of the raw material cost or an amount */
  discount_type?: 'PCT' | 'AMT';
  discount_value?: number | null;
  byproducts?: Array<{ product_id: number; store?: string; qty: number; cost_pct: number }>;
  costs?: Array<{ description: string; pct?: number | null; amount?: number | null }>;
  /** Also save the components as a BOM with this name (for next time) */
  save_bom_name?: string | null;
};

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const storeOk = (s: string): s is StoreLocation => (MFG_STORES as string[]).includes(s);
const STORE_LABEL: Record<string, string> = {
  RAW_MATERIAL_STORE: 'Raw material store', SPARE_PARTS_STORE: 'Spare parts store', WIP_LINE: 'Production line (WIP)',
  FINISHED_GOODS_STORE: 'Finished goods store', QUARANTINE: 'Quarantine', DAMAGED_HOLD: 'Damaged hold',
};

/**
 * Next bill number MJ/FY/nnnn – the lowest free number, so a deleted bill's number is used again
 * and the series stays 0001, 0002, 0003 … with no gaps.
 */
export function nextMfgNumber(db: Db, date = todayISO()): string {
  const fy = fyLabel(date);
  const used = new Set((db.prepare(`SELECT number FROM mfg_journals WHERE number LIKE ?`).all(`MJ/${fy}/%`) as any[]).map((r) => Number(String(r.number).split('/').pop()) || 0));
  let n = 1;
  while (used.has(n)) n++;
  return `MJ/${fy}/${String(n).padStart(4, '0')}`;
}

/**
 * Takes a production bill back out: raw materials go back to their stores, the product made comes
 * out of stock, its stock-ledger lines are removed and the bill is deleted.
 * Refused if the product made is no longer in stock (already sold / used).
 */
function undoJournal(db: Db, id: number, why: 'delete' | 'change') {
  const j = db.prepare(`SELECT j.*, p.name AS product_name, p.unit FROM mfg_journals j JOIN products p ON p.id = j.product_id WHERE j.id = ?`).get(id) as any;
  if (!j) throw new AppError(404, 'NOT_FOUND', 'Production bill not found.');
  const moves = db.prepare(
    `SELECT l.product_id, l.store, SUM(l.qty_delta) AS d, p.name, p.unit FROM stock_ledger l JOIN products p ON p.id = l.product_id
     WHERE l.ref_type = 'mfg_journal' AND l.ref_id = ? GROUP BY l.product_id, l.store`,
  ).all(id) as any[];
  for (const m of moves) {
    const have = Number((db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(m.product_id, m.store) as any)?.qty ?? 0);
    const after = round2(have - m.d);
    if (after < -1e-9) {
      throw new AppError(422, 'ALREADY_USED',
        `Cannot ${why} ${j.number}: ${m.d} ${m.unit} ${m.name} was made by it but only ${have} ${m.unit} is left in ${STORE_LABEL[m.store] ?? m.store} – the rest has been sold or used.`);
    }
    db.prepare(`UPDATE stock_balances SET qty = ?, updated_at = datetime('now') WHERE product_id = ? AND store = ?`).run(after, m.product_id, m.store);
  }
  db.prepare(`DELETE FROM stock_ledger WHERE ref_type = 'mfg_journal' AND ref_id = ?`).run(id);
  db.prepare(`DELETE FROM mfg_journal_lines WHERE journal_id = ?`).run(id);
  db.prepare(`DELETE FROM mfg_journal_costs WHERE journal_id = ?`).run(id);
  db.prepare(`DELETE FROM mfg_journals WHERE id = ?`).run(id);
  return j;
}

export function deleteJournal(db: Db, id: number) {
  return withTx(db, () => {
    const j = undoJournal(db, id, 'delete');
    logAudit(db, 'PRODUCTION', 'DELETE_MFG_JOURNAL', 'mfg_journal', id,
      `${j.number} deleted: ${j.qty} ${j.unit} ${j.product_name} taken out of stock, raw materials put back (total was ₹${j.total_amount ?? j.components_cost}).`);
    return { deleted: j.number };
  });
}

/** Edit = take the old bill back out, then save the new details under the SAME number */
export function updateJournal(db: Db, id: number, input: MfgInput) {
  return createJournal(db, input, { replaceId: id });
}

export function createJournal(db: Db, input: MfgInput, opts: { replaceId?: number } = {}) {
  const date = input.date || todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError(400, 'BAD_DATE', 'Enter the date.');
  if (date > todayISO()) throw new AppError(400, 'FUTURE_DATE', 'The date cannot be in the future.');
  if (!(input.qty > 0)) throw new AppError(400, 'BAD_QTY', 'Enter the quantity to make (more than 0).');
  if (input.quote_price != null && !(input.quote_price >= 0)) throw new AppError(400, 'BAD_PRICE', 'Price to quote cannot be negative.');
  if (input.quote_total != null && !(input.quote_total >= 0)) throw new AppError(400, 'BAD_PRICE', 'Price to quote cannot be negative.');
  const quoteTotal = input.quote_total != null ? round2(input.quote_total) : input.quote_price != null ? round2(input.quote_price * input.qty) : null;
  const quoteUnit = input.quote_total != null ? round2(input.quote_total / input.qty) : input.quote_price != null ? round2(input.quote_price) : null;
  if (input.store && !storeOk(input.store)) throw new AppError(400, 'STORE_REQUIRED', 'Choose the godown the product goes into.');
  if (!input.components?.length) throw new AppError(400, 'NO_COMPONENTS', 'Add at least one component (what is used up).');
  const pct = (input.byproducts ?? []).reduce((s, b) => s + (b.cost_pct || 0), 0);
  if (pct >= 100) throw new AppError(400, 'COST_PCT', `By-products take ${round2(pct)}% of the cost – it must be less than 100% so the main product gets a cost.`);

  return withTx(db, () => {
    // editing: the old bill is undone first (inside the same transaction – all or nothing)
    const old = opts.replaceId != null ? undoJournal(db, opts.replaceId, 'change') : null;
    const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(input.product_id) as any;
    if (!product) throw new AppError(404, 'NOT_FOUND', 'Choose the product to make.');
    // No godown given → the product goes to its usual store (finished goods, WIP …)
    const outStore: StoreLocation = input.store ? (input.store as StoreLocation) : targetStoreForCategory(product.category);
    const prodOf = (id: number, what: string) => {
      const p = db.prepare(`SELECT * FROM products WHERE id = ?`).get(id) as any;
      if (!p) throw new AppError(400, 'INVALID_PRODUCT', `${what}: product not found.`);
      return p;
    };
    const given = input.components.map((c, i) => {
      const p = prodOf(c.product_id, `Component row ${i + 1}`);
      if (p.id === product.id) throw new AppError(400, 'SELF_COMPONENT', `Row ${i + 1}: ${p.name} cannot be a component of itself.`);
      if (c.store && !storeOk(c.store)) throw new AppError(400, 'STORE_REQUIRED', `Component row ${i + 1}: choose the godown.`);
      if (!(c.qty > 0)) throw new AppError(400, 'BAD_QTY', `Component row ${i + 1}: enter a quantity more than 0.`);
      if (!(c.rate >= 0)) throw new AppError(400, 'BAD_RATE', `Component row ${i + 1}: rate cannot be negative.`);
      const gst = c.gst_rate != null ? Number(c.gst_rate) : Number(p.gst_rate ?? 0);
      if (c.gst_rate != null && !(MFG_GST_RATES as readonly number[]).includes(gst)) throw new AppError(400, 'BAD_GST', `Raw material row ${i + 1}: GST must be one of ${MFG_GST_RATES.join(', ')}%.`);
      const dp = Number(c.disc_pct ?? 0);
      if (!(dp >= 0 && dp <= 100)) throw new AppError(400, 'BAD_DISCOUNT', `Raw material row ${i + 1}: discount must be 0 to 100%.`);
      return { ...c, qty: r3(c.qty), rate: round2(c.rate), gst_rate: gst, disc_pct: round2(dp), p };
    });
    // No godown given → take the raw material from wherever it is in stock: its usual store first, then the fullest
    const left = new Map<string, number>();
    const haveIn = (pid: number, st: string) => left.get(`${pid}|${st}`) ?? Number((db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(pid, st) as any)?.qty ?? 0);
    const comps = given.flatMap((c) => {
      if (c.store) return [c];
      const home = targetStoreForCategory(c.p.category);
      const stores = TAKE_FROM.map((st) => ({ st, q: haveIn(c.p.id, st) })).filter((x) => x.q > 1e-9)
        .sort((a, b) => (a.st === home ? -1 : b.st === home ? 1 : b.q - a.q));
      const total = r3(stores.reduce((s, x) => s + x.q, 0));
      if (total + 1e-9 < c.qty) throw new AppError(422, 'INSUFFICIENT_STOCK', `Not enough ${c.p.name}: in stock ${total} ${c.p.unit}, needed ${c.qty} ${c.p.unit}.`);
      const out: typeof given = [];
      let need = c.qty;
      for (const { st, q } of stores) {
        if (need <= 1e-9) break;
        const take = r3(Math.min(need, q));
        out.push({ ...c, store: st, qty: take });
        left.set(`${c.p.id}|${st}`, r3(q - take));
        need = r3(need - take);
      }
      return out;
    });
    // Enough stock for every component (rows of the same item + godown added together)
    const need = new Map<string, { p: any; store: string; qty: number }>();
    for (const c of comps) {
      const k = `${c.p.id}|${c.store}`;
      need.set(k, { p: c.p, store: c.store as string, qty: r3((need.get(k)?.qty ?? 0) + c.qty) });
    }
    for (const { p, store, qty } of need.values()) {
      const have = Number((db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(p.id, store) as any)?.qty ?? 0);
      if (have + 1e-9 < qty) throw new AppError(422, 'INSUFFICIENT_STOCK', `Not enough ${p.name} in ${STORE_LABEL[store] ?? store}: available ${have} ${p.unit}, needed ${qty} ${p.unit}.`);
    }
    const bys = (input.byproducts ?? []).map((b, i) => {
      const p = prodOf(b.product_id, `By-product row ${i + 1}`);
      if (p.id === product.id) throw new AppError(400, 'SELF_BYPRODUCT', `By-product row ${i + 1}: that is the main product – change the quantity at the top instead.`);
      if (!b.store || !storeOk(b.store)) throw new AppError(400, 'STORE_REQUIRED', `By-product row ${i + 1}: choose the godown.`);
      if (!(b.qty > 0)) throw new AppError(400, 'BAD_QTY', `By-product row ${i + 1}: enter a quantity more than 0.`);
      if (!(b.cost_pct >= 0)) throw new AppError(400, 'COST_PCT', `By-product row ${i + 1}: % of cost cannot be negative.`);
      return { ...b, qty: r3(b.qty), cost_pct: round2(b.cost_pct), p };
    });
    const costsIn = (input.costs ?? []).filter((c) => (c.description ?? '').trim() || c.pct || c.amount).map((c, i) => {
      const d = (c.description ?? '').trim().slice(0, 120);
      if (!d) throw new AppError(400, 'COST_TYPE', `Additional cost row ${i + 1}: enter the type of cost (e.g. Labour charges).`);
      if ((c.pct ?? 0) < 0 || (c.amount ?? 0) < 0) throw new AppError(400, 'COST_NEGATIVE', `Additional cost row ${i + 1}: cannot be negative.`);
      if (!c.pct && !c.amount) throw new AppError(400, 'COST_EMPTY', `Additional cost row ${i + 1}: enter a percentage or an amount.`);
      return { description: d, pct: c.pct ? round2(c.pct) : null, amount: c.pct ? null : round2(c.amount ?? 0) };
    });
    let bomId: number | null = null;
    if (input.bom_id) {
      const bom = db.prepare(`SELECT * FROM mfg_boms WHERE id = ?`).get(input.bom_id) as any;
      if (!bom) throw new AppError(404, 'NOT_FOUND', 'BOM not found.');
      if (bom.product_id !== product.id) throw new AppError(400, 'BOM_PRODUCT', `BOM ${bom.name} is for another product.`);
      bomId = bom.id;
    }

    const t = calcJournal({ qty: r3(input.qty), components: comps, byproducts: bys, costs: costsIn });
    const qty = r3(input.qty);
    // Bill: overall discount before GST, then GST per raw material
    const dType = input.discount_type === 'PCT' ? 'PCT' : 'AMT';
    const dValue = round2(Math.max(0, Number(input.discount_value) || 0));
    if (dType === 'PCT' && dValue > 100) throw new AppError(400, 'BAD_DISCOUNT', 'Discount cannot be more than 100%.');
    const bill = calcMfgBill(t.components, { type: dType, value: dValue });
    if (dType === 'AMT' && dValue > bill.subtotal + 1e-9) throw new AppError(400, 'BAD_DISCOUNT', `Discount ₹${dValue} is more than the raw material cost ₹${bill.subtotal}.`);
    // stock cost of the product = raw material cost after the discount (GST is not part of the cost)
    const rate = qty > 0 ? round2((t.primary_cost - bill.line_discount - bill.discount_amount) / qty) : 0;
    // an edited bill keeps its number (unless its date moves to another financial year)
    const number = old && fyLabel(old.date) === fyLabel(date) ? old.number : nextMfgNumber(db, date);
    const who = old?.created_by ?? currentActor();
    const res = db.prepare(
      `INSERT INTO mfg_journals (number, date, product_id, bom_id, store, qty, components_cost, additional_cost, effective_cost, byproduct_cost, primary_cost, rate, narration, created_by, quote_price, quote_total,
        discount_type, discount_value, discount_amount, taxable_value, cgst, sgst, gst_amount, total_amount, line_discount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(number, date, product.id, bomId, outStore, qty, t.components_cost, t.additional_cost, t.effective_cost, t.byproduct_cost, t.primary_cost, rate,
      (input.narration ?? '').trim().slice(0, 500) || null, who, quoteUnit, quoteTotal,
      dType, dValue, bill.discount_amount, bill.taxable_value, bill.cgst, bill.sgst, bill.gst_amount, bill.total_amount, bill.line_discount);
    const id = Number(res.lastInsertRowid);
    const line = db.prepare(`INSERT INTO mfg_journal_lines (journal_id, kind, line_no, product_id, store, qty, cost_pct, rate, amount, gst_rate, discount, taxable, cgst, sgst, gst_amount, disc_pct, line_discount) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const ref = { refType: 'mfg_journal', refId: id, refNumber: number };
    bill.lines.forEach((c, i) => {
      line.run(id, 'COMPONENT', i + 1, c.product_id, c.store as string, c.qty, 0, c.rate, c.amount, c.gst_rate, c.discount, c.taxable, c.cgst, c.sgst, c.gst_amount, c.disc_pct, c.line_discount);
      adjustStock(db, { productId: c.product_id, store: c.store as StoreLocation, delta: -c.qty, movementType: 'MFG_CONSUME', ...ref, notes: `Used to make ${qty} ${product.unit} ${product.name}` });
    });
    adjustStock(db, { productId: product.id, store: outStore, delta: qty, movementType: 'MFG_PRODUCE', ...ref, notes: `Made – effective rate ₹${rate} per ${product.unit}` });
    t.byproducts.forEach((b, i) => {
      line.run(id, 'BYPRODUCT', i + 1, b.product_id, b.store as string, b.qty, b.cost_pct, b.rate, b.amount, 0, 0, b.amount, 0, 0, 0, 0, 0);
      adjustStock(db, { productId: b.product_id, store: b.store as StoreLocation, delta: b.qty, movementType: 'MFG_BYPRODUCT', ...ref, notes: `By-product / scrap of ${number}` });
    });
    const cost = db.prepare(`INSERT INTO mfg_journal_costs (journal_id, line_no, description, pct, amount) VALUES (?, ?, ?, ?, ?)`);
    t.costs.forEach((c, i) => cost.run(id, i + 1, c.description, c.pct ?? null, c.amount));

    // Save the components as a BOM for next time
    const bomName = (input.save_bom_name ?? '').trim().slice(0, 80);
    if (bomName) {
      if (db.prepare(`SELECT 1 FROM mfg_boms WHERE name = ?`).get(bomName)) throw new AppError(409, 'BOM_EXISTS', `A BOM named "${bomName}" already exists – choose another name.`);
      const b = db.prepare(`INSERT INTO mfg_boms (name, product_id, base_qty, created_by) VALUES (?, ?, ?, ?)`).run(bomName, product.id, qty, who);
      const bid = Number(b.lastInsertRowid);
      const bl = db.prepare(`INSERT INTO mfg_bom_lines (bom_id, product_id, store, qty) VALUES (?, ?, ?, ?)`);
      for (const c of comps) bl.run(bid, c.product_id, c.store as string, c.qty);
      db.prepare(`UPDATE mfg_journals SET bom_id = COALESCE(bom_id, ?) WHERE id = ?`).run(bid, id);
      logAudit(db, 'PRODUCTION', 'CREATE_BOM', 'mfg_bom', bid, `BOM ${bomName} saved for ${product.name} (${qty} ${product.unit}, ${comps.length} component${comps.length === 1 ? '' : 's'}).`);
    }
    logAudit(db, 'PRODUCTION', old ? 'UPDATE_MFG_JOURNAL' : 'CREATE_MFG_JOURNAL', 'mfg_journal', id,
      `${old ? 'Edited – ' : ''}${number}: made ${qty} ${product.unit} ${product.name} into ${STORE_LABEL[outStore]} – raw material cost ₹${t.components_cost}${bill.line_discount + bill.discount_amount ? `, discount ₹${round2(bill.line_discount + bill.discount_amount)}` : ''}, GST ₹${bill.gst_amount}, total ₹${bill.total_amount}, rate ₹${rate}/${product.unit}${quoteTotal != null ? `, quoted ₹${quoteTotal}` : ''}.`);
    return getJournal(db, id);
  });
}

export function getJournal(db: Db, id: number) {
  const j = db.prepare(
    `SELECT j.*, p.name AS product_name, p.sku, p.unit, b.name AS bom_name FROM mfg_journals j
     JOIN products p ON p.id = j.product_id LEFT JOIN mfg_boms b ON b.id = j.bom_id WHERE j.id = ?`,
  ).get(id) as any;
  if (!j) throw new AppError(404, 'NOT_FOUND', 'Manufacturing journal not found.');
  const lines = db.prepare(
    `SELECT l.*, p.name AS product_name, p.sku, p.unit, p.hsn_code FROM mfg_journal_lines l JOIN products p ON p.id = l.product_id WHERE l.journal_id = ? ORDER BY l.kind, l.line_no`,
  ).all(id) as any[];
  j.components = lines.filter((l) => l.kind === 'COMPONENT');
  j.byproducts = lines.filter((l) => l.kind === 'BYPRODUCT');
  j.costs = db.prepare(`SELECT * FROM mfg_journal_costs WHERE journal_id = ? ORDER BY line_no`).all(id);
  return j;
}

export function listJournals(db: Db, q: { from?: unknown; to?: unknown } = {}) {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q.from ?? '')) ? String(q.from) : '0000-01-01';
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q.to ?? '')) ? String(q.to) : '9999-12-31';
  return db.prepare(
    `SELECT j.*, p.name AS product_name, p.sku, p.unit, b.name AS bom_name,
            (SELECT COUNT(DISTINCT l.product_id) FROM mfg_journal_lines l WHERE l.journal_id = j.id AND l.kind = 'COMPONENT') AS components,
            (SELECT COUNT(*) FROM mfg_journal_lines l WHERE l.journal_id = j.id AND l.kind = 'BYPRODUCT') AS byproducts
     FROM mfg_journals j JOIN products p ON p.id = j.product_id LEFT JOIN mfg_boms b ON b.id = j.bom_id
     WHERE j.date BETWEEN ? AND ? ORDER BY j.date DESC, j.id DESC`,
  ).all(from, to);
}

export function listBoms(db: Db) {
  const boms = db.prepare(`SELECT b.*, p.name AS product_name, p.unit FROM mfg_boms b JOIN products p ON p.id = b.product_id ORDER BY b.name`).all() as any[];
  const lines = db.prepare(`SELECT l.*, p.name AS product_name, p.unit FROM mfg_bom_lines l JOIN products p ON p.id = l.product_id WHERE l.bom_id = ? ORDER BY l.id`);
  return boms.map((b) => ({ ...b, lines: lines.all(b.id) }));
}

/**
 * Recipe of each product = the raw materials of its latest production, per 1 unit of the product
 * (a raw material taken from two stores is added together).
 */
export function mfgRecipes(db: Db): Record<string, { from: string; lines: { product_id: number; qty_per_unit: number }[] }> {
  const latest = db.prepare(
    `SELECT j.id, j.number, j.product_id, j.qty FROM mfg_journals j
     WHERE j.id = (SELECT j2.id FROM mfg_journals j2 WHERE j2.product_id = j.product_id ORDER BY j2.date DESC, j2.id DESC LIMIT 1)`,
  ).all() as any[];
  const lines = db.prepare(`SELECT product_id, SUM(qty) AS qty, MIN(line_no) AS first FROM mfg_journal_lines WHERE journal_id = ? AND kind = 'COMPONENT' GROUP BY product_id ORDER BY first`);
  const out: Record<string, { from: string; lines: { product_id: number; qty_per_unit: number }[] }> = {};
  for (const j of latest) {
    out[String(j.product_id)] = {
      from: j.number,
      lines: (lines.all(j.id) as any[]).map((l) => ({ product_id: l.product_id, qty_per_unit: Math.round((l.qty / j.qty) * 1e6) / 1e6 })),
    };
  }
  return out;
}

/** What the screen needs: godowns, stock per item & godown, last rates, recipes and saved BOMs. */
export function mfgOptions(db: Db) {
  const stock = db.prepare(`SELECT product_id, store, qty FROM stock_balances WHERE qty > 0`).all();
  const rates = costRates(db);
  return { stores: MFG_STORES.map((s) => ({ id: s, label: STORE_LABEL[s] })), stock, rates, recipes: mfgRecipes(db), boms: listBoms(db), next_number: nextMfgNumber(db) };
}
