import type { Db } from './db.js';
import { ACCESS_TABS, accessLabel, type AccessTab } from '../shared/access.js';
import { HOWTO, TRAINING, trainBrain, type Brain } from './assistantBrain.js';
import { learnedRows, learnedVersion, learningStats, lastTurn, logTurn, phraseOf, remember, type LearnSource, type LoggedTurn, type Outcome } from './assistantLearning.js';

/**
 * ERP Assistant – the chat bubble in the bottom-right corner.
 *
 * Every answer comes from the live database through the "data tools" below, and every tool is tied to a tab:
 * the Owner / Admin (PIN) can use them all, an employee only those for the tabs ticked on their login.
 * The check is done here on the server, so the chat can never show what the person is not allowed to see.
 *
 * Two engines:
 *  - built-in (free, works offline): understands everyday questions by their words and answers from the tools.
 *  - Claude AI (optional): used automatically when ANTHROPIC_API_KEY is set on the server. Claude gets only the
 *    tools this person may use, so the same limits apply.
 */

export type ScopeRole = 'OWNER' | 'ADMIN' | 'PURCHASE_MANAGER' | 'MANAGER';
export interface AssistantScope {
  who: string;
  role: ScopeRole;
  /** Owner / Admin signed in with the PIN: everything, including staff logins and everyone's activity */
  full: boolean;
  /** Tabs on an employee login (ignored when full) */
  tabs: string[];
}
export interface ChatTurn { role: 'user' | 'assistant'; text: string }
export type EngineName = 'built-in' | 'local-ai' | 'claude';
export interface AssistantReply {
  reply: string; engine: EngineName; suggestions: string[];
  /** built-in engine: id of this answer in the chat log (for 👍 / 👎) and whether it just learned something new */
  id?: number; learned?: boolean;
}

/** 'admin' = Owner / Admin only; null = everyone signed in (the tool itself limits what it shows) */
type ToolTab = AccessTab | 'admin' | null;

// ---------------------------------------------------------------- helpers
const PERIODS = ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'this_year', 'all'] as const;
type Period = (typeof PERIODS)[number];
const PERIOD_LABEL: Record<Period, string> = {
  today: 'today', yesterday: 'yesterday', this_week: 'this week', last_week: 'last week',
  this_month: 'this month', last_month: 'last month', this_year: 'this financial year', all: 'all time',
};
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** [from, to] as YYYY-MM-DD (inclusive), local time. Financial year runs April–March. */
export function periodRange(p: Period, now = new Date()): [string, string] {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const add = (x: Date, n: number) => new Date(x.getFullYear(), x.getMonth(), x.getDate() + n);
  const monday = add(d, -((d.getDay() + 6) % 7));
  switch (p) {
    case 'today': return [ymd(d), ymd(d)];
    case 'yesterday': return [ymd(add(d, -1)), ymd(add(d, -1))];
    case 'this_week': return [ymd(monday), ymd(d)];
    case 'last_week': return [ymd(add(monday, -7)), ymd(add(monday, -1))];
    case 'this_month': return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(d)];
    case 'last_month': return [ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1)), ymd(new Date(d.getFullYear(), d.getMonth(), 0))];
    case 'this_year': {
      const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
      return [`${y}-04-01`, ymd(d)];
    }
    default: return ['0000-01-01', '9999-12-31'];
  }
}
const asPeriod = (v: unknown, dflt: Period): Period => ((PERIODS as readonly string[]).includes(String(v)) ? (v as Period) : dflt);
const str = (v: unknown, max = 60) => String(v ?? '').trim().slice(0, max);
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const n2 = (v: unknown) => Math.round((Number(v) || 0) * 100) / 100;
export const rupees = (v: unknown) => `₹${(Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 })}`;
const qtyFmt = (v: unknown) => (Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const STORE_LABEL: Record<string, string> = {
  RECEIVING: 'Receiving', RAW_MATERIAL_STORE: 'Raw material store', SPARE_PARTS_STORE: 'Spare parts store', QUARANTINE: 'Quarantine',
  WIP_LINE: 'Production line', FINISHED_GOODS_STORE: 'Finished goods store', DAMAGED_HOLD: 'Damaged hold',
};
const storeName = (s: string) => STORE_LABEL[s] ?? s;
const tableExists = (db: Db, t: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t);
const all = (db: Db, sql: string, ...p: any[]) => db.prepare(sql).all(...p) as any[];
const one = (db: Db, sql: string, ...p: any[]) => (db.prepare(sql).get(...p) as any) ?? {};

// ---------------------------------------------------------------- data tools
interface ToolDef {
  name: string;
  tab: ToolTab;
  area: string;
  description: string;
  props: Record<string, { type: 'string'; description: string; enum?: readonly string[] }>;
  run: (db: Db, input: Record<string, unknown>, scope: AssistantScope) => unknown;
}
const periodProp = (dflt: string) => ({ type: 'string' as const, enum: PERIODS, description: `Time period (default ${dflt}). this_year = financial year from 1 April.` });

const TOOLS: ToolDef[] = [
  {
    name: 'vendors', tab: 'stage1', area: 'Buying',
    description: 'Vendors (suppliers): how many, which are waiting for verification, and details of vendors matching a name, code, phone or GSTIN.',
    props: { search: { type: 'string', description: 'Part of a vendor name, code, phone or GSTIN (optional)' } },
    run: (db, i) => {
      const s = str(i.search);
      const c = one(db, `SELECT COUNT(*) AS total, SUM(is_active) AS active, SUM(CASE WHEN verified = 0 THEN 1 ELSE 0 END) AS unverified FROM vendors`);
      const rows = all(db,
        `SELECT code, name, phone, gstin, state_code, payment_terms, verified, is_active FROM vendors
         ${s ? `WHERE name LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\' OR IFNULL(phone,'') LIKE ? ESCAPE '\\' OR IFNULL(gstin,'') LIKE ? ESCAPE '\\'` : ''}
         ORDER BY id DESC LIMIT 10`, ...(s ? [like(s), like(s), like(s), like(s)] : []));
      return { total: c.total ?? 0, active: c.active ?? 0, waiting_verification: c.unverified ?? 0, search: s || null, vendors: rows.map((r) => ({ ...r, verified: !!r.verified, is_active: !!r.is_active })) };
    },
  },
  {
    name: 'quotations', tab: 'stage1', area: 'Buying',
    description: 'Vendor quotations: count by status (DRAFT, APPROVED, REJECTED, CONVERTED) and the latest ones.',
    props: { status: { type: 'string', enum: ['DRAFT', 'APPROVED', 'REJECTED', 'CONVERTED'], description: 'Only this status (optional)' } },
    run: (db, i) => {
      const st = ['DRAFT', 'APPROVED', 'REJECTED', 'CONVERTED'].includes(String(i.status)) ? String(i.status) : '';
      const by = all(db, `SELECT status, COUNT(*) AS count, SUM(total_amount) AS amount FROM quotations GROUP BY status`);
      const recent = all(db,
        `SELECT q.number, v.name AS vendor, q.date, q.status, q.total_amount FROM quotations q JOIN vendors v ON v.id = q.vendor_id
         ${st ? 'WHERE q.status = ?' : ''} ORDER BY q.id DESC LIMIT 8`, ...(st ? [st] : []));
      return { by_status: by.map((r) => ({ ...r, amount: n2(r.amount) })), recent };
    },
  },
  {
    name: 'purchase_orders', tab: 'stage1', area: 'Buying',
    description: 'Purchase orders: open orders still to be received, late orders (past expected date) and totals.',
    props: {},
    run: (db) => {
      const today = ymd(new Date());
      const by = all(db, `SELECT status, COUNT(*) AS count, SUM(total_amount) AS amount FROM purchase_orders GROUP BY status`);
      const open = all(db,
        `SELECT p.number, v.name AS vendor, p.date, p.expected_date, p.status, p.receipt_status, p.total_amount
         FROM purchase_orders p JOIN vendors v ON v.id = p.vendor_id
         WHERE p.status IN ('ISSUED','PARTIALLY_RECEIVED') ORDER BY p.expected_date IS NULL, p.expected_date LIMIT 10`);
      return { by_status: by.map((r) => ({ ...r, amount: n2(r.amount) })), open_orders: open, late_orders: open.filter((o) => o.expected_date && o.expected_date < today).length };
    },
  },
  {
    name: 'purchase_bills', tab: 'stage1', area: 'Buying',
    description: 'Purchase bills (purchase entries) in a period: count, total, top vendors, latest bills. Also money still owed to each vendor (bills minus payments minus credit notes).',
    props: { period: periodProp('this_month'), vendor: { type: 'string', description: 'Part of a vendor name (optional)' } },
    run: (db, i) => {
      const p = asPeriod(i.period, 'this_month');
      const [from, to] = periodRange(p);
      const v = str(i.vendor);
      const vf = v ? `AND v.name LIKE ? ESCAPE '\\'` : '';
      const args = [from, to, ...(v ? [like(v)] : [])];
      const t = one(db, `SELECT COUNT(*) AS bills, SUM(e.net_payable) AS total, SUM(e.cgst + e.sgst + e.igst) AS gst FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.date BETWEEN ? AND ? ${vf}`, ...args);
      const top = all(db, `SELECT v.name AS vendor, COUNT(*) AS bills, SUM(e.net_payable) AS total FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.date BETWEEN ? AND ? ${vf} GROUP BY v.id ORDER BY total DESC LIMIT 5`, ...args);
      const recent = all(db, `SELECT e.number, e.invoice_no, v.name AS vendor, e.date, e.payment_mode, e.net_payable FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.date BETWEEN ? AND ? ${vf} ORDER BY e.date DESC, e.id DESC LIMIT 6`, ...args);
      const paid = tableExists(db, 'supplier_payments') ? 'IFNULL((SELECT SUM(amount) FROM supplier_payments sp WHERE sp.vendor_id = v.id), 0)' : '0';
      const ret = tableExists(db, 'purchase_returns') ? 'IFNULL((SELECT SUM(total) FROM purchase_returns pr WHERE pr.vendor_id = v.id), 0)' : '0';
      const dues = all(db,
        `SELECT v.name AS vendor, ROUND(SUM(e.net_payable) - ${paid} - ${ret}, 2) AS owed
         FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.payment_mode = 'CREDIT' ${v ? `AND v.name LIKE ? ESCAPE '\\'` : ''}
         GROUP BY v.id HAVING owed > 0.5 ORDER BY owed DESC LIMIT 8`, ...(v ? [like(v)] : []));
      return { period: PERIOD_LABEL[p], from, to, vendor: v || null, bills: t.bills ?? 0, total: n2(t.total), gst: n2(t.gst), top_vendors: top, recent_bills: recent, owed_to_vendors: dues, owed_total: n2(dues.reduce((a, r) => a + r.owed, 0)) };
    },
  },
  {
    name: 'goods_receipts', tab: 'stage2', area: 'Receiving goods',
    description: 'Goods received (deliveries checked in) in a period, the latest receipts, and purchase orders still waiting for delivery.',
    props: { period: periodProp('this_month') },
    run: (db, i) => {
      const p = asPeriod(i.period, 'this_month');
      const [from, to] = periodRange(p);
      const rec = tableExists(db, 'purchase_receipts')
        ? all(db, `SELECT r.number, v.name AS vendor, r.date, (SELECT COUNT(*) FROM purchase_receipt_lines l WHERE l.receipt_id = r.id) AS items FROM purchase_receipts r JOIN vendors v ON v.id = r.vendor_id WHERE r.date BETWEEN ? AND ? ORDER BY r.date DESC, r.id DESC LIMIT 8`, from, to)
        : [];
      const count = tableExists(db, 'purchase_receipts') ? one(db, `SELECT COUNT(*) AS c FROM purchase_receipts WHERE date BETWEEN ? AND ?`, from, to).c ?? 0 : 0;
      const waiting = one(db, `SELECT COUNT(*) AS c FROM purchase_orders WHERE status IN ('ISSUED','PARTIALLY_RECEIVED')`).c ?? 0;
      const peCols = new Set(all(db, `PRAGMA table_info(purchase_entries)`).map((c) => c.name));
      const billsWaiting = peCols.has('receipt_status')
        ? all(db, `SELECT e.number, e.invoice_no, v.name AS vendor, e.date, e.net_payable FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.receipt_status = 'PENDING' ORDER BY e.date LIMIT 10`)
        : [];
      return { period: PERIOD_LABEL[p], receipts: count, recent: rec, purchase_orders_waiting_delivery: waiting, bills_waiting_for_goods: billsWaiting };
    },
  },
  {
    name: 'production', tab: 'stage3', area: 'Production',
    description: 'Production bills (manufacturing journals) in a period: how much of each product was made and at what cost.',
    props: { period: periodProp('this_month'), product: { type: 'string', description: 'Part of a product name (optional)' } },
    run: (db, i) => {
      if (!tableExists(db, 'mfg_journals')) return { journals: 0 };
      const p = asPeriod(i.period, 'this_month');
      const [from, to] = periodRange(p);
      const pr = str(i.product);
      const pf = pr ? `AND p.name LIKE ? ESCAPE '\\'` : '';
      const args = [from, to, ...(pr ? [like(pr)] : [])];
      const t = one(db, `SELECT COUNT(*) AS journals, SUM(j.effective_cost) AS cost FROM mfg_journals j JOIN products p ON p.id = j.product_id WHERE j.date BETWEEN ? AND ? ${pf}`, ...args);
      const byProduct = all(db, `SELECT p.name AS product, p.unit, SUM(j.qty) AS qty, SUM(j.effective_cost) AS cost FROM mfg_journals j JOIN products p ON p.id = j.product_id WHERE j.date BETWEEN ? AND ? ${pf} GROUP BY p.id ORDER BY qty DESC LIMIT 8`, ...args);
      const recent = all(db, `SELECT j.number, j.date, p.name AS product, j.qty, j.rate, j.effective_cost FROM mfg_journals j JOIN products p ON p.id = j.product_id WHERE j.date BETWEEN ? AND ? ${pf} ORDER BY j.date DESC, j.id DESC LIMIT 6`, ...args);
      return { period: PERIOD_LABEL[p], journals: t.journals ?? 0, total_cost: n2(t.cost), by_product: byProduct.map((r) => ({ ...r, cost: n2(r.cost) })), recent };
    },
  },
  {
    name: 'stock', tab: 'stage4', area: 'Stock control',
    description: 'Stock on hand: items below their reorder level, and the quantity of any product in each store.',
    props: { search: { type: 'string', description: 'Part of a product name or SKU (optional)' } },
    run: (db, i) => {
      const s = str(i.search);
      const totals = `SELECT p.id, p.sku, p.name, p.unit, p.category, p.reorder_level, IFNULL(SUM(CASE WHEN b.store <> 'DAMAGED_HOLD' THEN b.qty END), 0) AS on_hand
        FROM products p LEFT JOIN stock_balances b ON b.product_id = p.id`;
      const low = all(db, `${totals} GROUP BY p.id HAVING p.reorder_level > 0 AND on_hand < p.reorder_level ORDER BY on_hand / p.reorder_level LIMIT 10`);
      const c = one(db, `SELECT COUNT(*) AS products FROM products`);
      const findBy = (t: string) => all(db, `${totals} WHERE p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' GROUP BY p.id ORDER BY p.name LIMIT 8`, like(t), like(t));
      let found = s ? findBy(s) : [];
      if (s && !found.length && /s$/i.test(s) && s.length > 3) found = findBy(s.replace(/(es|s)$/i, '')); // "bearings" → "bearing"
      const stores = (id: number) => all(db, `SELECT store, qty FROM stock_balances WHERE product_id = ? AND qty > 0 ORDER BY qty DESC`, id).map((r) => ({ store: storeName(r.store), qty: r.qty }));
      return {
        products: c.products ?? 0,
        below_reorder_level: low.map((r) => ({ sku: r.sku, name: r.name, unit: r.unit, qty: r.on_hand, reorder_level: r.reorder_level })),
        search: s || null,
        found: found.map((r) => ({ sku: r.sku, name: r.name, unit: r.unit, category: r.category, qty: r.on_hand, reorder_level: r.reorder_level, stores: stores(r.id) })),
      };
    },
  },
  {
    name: 'sales', tab: 'sales', area: 'Sales',
    description: 'Sales invoices in a period: count, total, GST, top customers and latest invoices, plus customer count, estimates and sales returns.',
    props: { period: periodProp('this_month'), customer: { type: 'string', description: 'Part of a customer name (optional)' } },
    run: (db, i) => {
      if (!tableExists(db, 'sales_invoices')) return { invoices: 0 };
      const p = asPeriod(i.period, 'this_month');
      const [from, to] = periodRange(p);
      const cu = str(i.customer);
      const cf = cu ? `AND c.name LIKE ? ESCAPE '\\'` : '';
      const args = [from, to, ...(cu ? [like(cu)] : [])];
      const t = one(db, `SELECT COUNT(*) AS invoices, SUM(s.net_receivable) AS total, SUM(s.cgst + s.sgst + s.igst) AS gst FROM sales_invoices s JOIN customers c ON c.id = s.customer_id WHERE s.date BETWEEN ? AND ? ${cf}`, ...args);
      const top = all(db, `SELECT c.name AS customer, COUNT(*) AS invoices, SUM(s.net_receivable) AS total FROM sales_invoices s JOIN customers c ON c.id = s.customer_id WHERE s.date BETWEEN ? AND ? ${cf} GROUP BY c.id ORDER BY total DESC LIMIT 5`, ...args);
      const recent = all(db, `SELECT s.number, c.name AS customer, s.date, s.payment_mode, s.net_receivable FROM sales_invoices s JOIN customers c ON c.id = s.customer_id WHERE s.date BETWEEN ? AND ? ${cf} ORDER BY s.date DESC, s.id DESC LIMIT 6`, ...args);
      const customers = one(db, `SELECT COUNT(*) AS c FROM customers`).c ?? 0;
      const est = tableExists(db, 'sales_estimates') ? one(db, `SELECT COUNT(*) AS c, SUM(total) AS t FROM sales_estimates WHERE date BETWEEN ? AND ?`, from, to) : {};
      const ret = tableExists(db, 'sales_returns') ? one(db, `SELECT COUNT(*) AS c, SUM(total) AS t FROM sales_returns WHERE date BETWEEN ? AND ?`, from, to) : {};
      return {
        period: PERIOD_LABEL[p], from, to, customer: cu || null, invoices: t.invoices ?? 0, total: n2(t.total), gst: n2(t.gst), top_customers: top, recent_invoices: recent,
        customers, estimates: { count: est.c ?? 0, total: n2(est.t) }, sales_returns: { count: ret.c ?? 0, total: n2(ret.t) },
      };
    },
  },
  {
    name: 'business_report', tab: 'reports', area: 'Reports',
    description: 'Month-by-month purchases vs sales for the last 6 months, and GST paid on purchases vs collected on sales in a period.',
    props: { period: periodProp('this_month') },
    run: (db, i) => {
      const p = asPeriod(i.period, 'this_month');
      const [from, to] = periodRange(p);
      const months: Array<{ month: string; purchases: number; sales: number }> = [];
      const now = new Date();
      for (let k = 5; k >= 0; k--) {
        const a = new Date(now.getFullYear(), now.getMonth() - k, 1);
        const b = new Date(now.getFullYear(), now.getMonth() - k + 1, 0);
        const pu = one(db, `SELECT SUM(net_payable) AS t FROM purchase_entries WHERE date BETWEEN ? AND ?`, ymd(a), ymd(b)).t;
        const sa = tableExists(db, 'sales_invoices') ? one(db, `SELECT SUM(net_receivable) AS t FROM sales_invoices WHERE date BETWEEN ? AND ?`, ymd(a), ymd(b)).t : 0;
        months.push({ month: a.toLocaleString('en-IN', { month: 'short', year: 'numeric' }), purchases: n2(pu), sales: n2(sa) });
      }
      const gIn = one(db, `SELECT SUM(cgst + sgst + igst) AS t FROM purchase_entries WHERE date BETWEEN ? AND ?`, from, to).t;
      const gOut = tableExists(db, 'sales_invoices') ? one(db, `SELECT SUM(cgst + sgst + igst) AS t FROM sales_invoices WHERE date BETWEEN ? AND ?`, from, to).t : 0;
      return { months, gst_period: PERIOD_LABEL[p], gst_paid_on_purchases: n2(gIn), gst_collected_on_sales: n2(gOut), gst_to_pay: n2((gOut || 0) - (gIn || 0)) };
    },
  },
  {
    name: 'damage_and_returns', tab: 'stage1', area: 'Buying',
    description: 'Damaged or short goods received from vendors (with whether a credit note was raised for them), purchase credit notes (goods returned to vendors with the reason), vendor debit notes, and stock kept in the damaged hold.',
    props: { period: periodProp('all'), vendor: { type: 'string', description: 'Part of a vendor name (optional)' } },
    run: (db, i) => {
      const p = asPeriod(i.period, 'all');
      const [from, to] = periodRange(p);
      const v = str(i.vendor);
      const vf = v ? `AND v.name LIKE ? ESCAPE '\\'` : '';
      const vArg = v ? [like(v)] : [];
      const damaged: any[] = [];
      if (tableExists(db, 'purchase_receipt_lines')) {
        const credited = tableExists(db, 'purchase_return_lines') ? 'IFNULL((SELECT SUM(prl.qty) FROM purchase_return_lines prl WHERE prl.entry_line_id = rl.pe_line_id), 0)' : '0';
        damaged.push(...all(db,
          `SELECT v.name AS vendor, r.number AS receipt, r.date, p.name AS product, p.unit, rl.damaged_qty AS damaged, rl.short_qty AS short, e.number AS bill, ${credited} AS credited_qty
           FROM purchase_receipt_lines rl JOIN purchase_receipts r ON r.id = rl.receipt_id JOIN vendors v ON v.id = r.vendor_id
           JOIN products p ON p.id = rl.product_id LEFT JOIN purchase_entries e ON e.id = rl.entry_id
           WHERE (rl.damaged_qty > 0 OR rl.short_qty > 0) AND r.date BETWEEN ? AND ? ${vf} ORDER BY r.date DESC, r.id DESC LIMIT 20`, from, to, ...vArg));
      }
      damaged.push(...all(db,
        `SELECT v.name AS vendor, g.number AS receipt, g.date, p.name AS product, p.unit, gl.damaged_qty AS damaged, gl.rejected_qty AS short, NULL AS bill, NULL AS credited_qty
         FROM grn_lines gl JOIN grns g ON g.id = gl.grn_id JOIN vendors v ON v.id = g.vendor_id JOIN products p ON p.id = gl.product_id
         WHERE (gl.damaged_qty > 0 OR gl.rejected_qty > 0) AND g.date BETWEEN ? AND ? ${vf} ORDER BY g.date DESC LIMIT 20`, from, to, ...vArg));
      const creditNotes = tableExists(db, 'purchase_returns') ? all(db,
        `SELECT pr.number, pr.date, v.name AS vendor, pr.reason, pr.total, e.number AS bill,
           (SELECT GROUP_CONCAT(p.name || ' × ' || l.qty, ', ') FROM purchase_return_lines l JOIN products p ON p.id = l.product_id WHERE l.return_id = pr.id) AS items
         FROM purchase_returns pr JOIN vendors v ON v.id = pr.vendor_id LEFT JOIN purchase_entries e ON e.id = pr.entry_id
         WHERE pr.date BETWEEN ? AND ? ${vf} ORDER BY pr.date DESC, pr.id DESC LIMIT 15`, from, to, ...vArg) : [];
      const debitNotes = all(db,
        `SELECT vr.debit_note_no AS number, vr.date, v.name AS vendor, vr.reason, vr.total_amount AS total
         FROM vendor_returns vr JOIN vendors v ON v.id = vr.vendor_id WHERE vr.date BETWEEN ? AND ? ${vf} ORDER BY vr.date DESC LIMIT 10`, from, to, ...vArg);
      const hold = all(db, `SELECT p.name AS product, p.unit, b.qty FROM stock_balances b JOIN products p ON p.id = b.product_id WHERE b.store = 'DAMAGED_HOLD' AND b.qty > 0 ORDER BY b.qty DESC LIMIT 10`);
      return {
        period: PERIOD_LABEL[p], vendor: v || null,
        damaged_or_short_received: damaged.map((d) => ({ ...d, credit_note_raised: d.credited_qty == null ? null : d.credited_qty > 0 })),
        credit_notes: creditNotes.map((c) => ({ ...c, total: n2(c.total) })),
        debit_notes: debitNotes.map((c) => ({ ...c, total: n2(c.total) })),
        damaged_hold_stock: hold,
      };
    },
  },
  {
    name: 'staff_logins', tab: 'admin', area: 'Staff logins',
    description: 'Employee logins: name, username, role, which tabs each can open, active or not, last sign-in. Owner / Admin only.',
    props: {},
    run: (db) => {
      if (!tableExists(db, 'app_users')) return { logins: [] };
      const rows = all(db, `SELECT name, username, role, tabs, active, last_login_at, created_by FROM app_users ORDER BY active DESC, name COLLATE NOCASE`);
      return {
        logins: rows.map((r) => {
          let tabs: string[] = [];
          try { tabs = JSON.parse(r.tabs); } catch { tabs = []; }
          return { name: r.name, username: r.username, role: r.role === 'PURCHASE_MANAGER' ? 'Purchase Manager' : 'Manager', tabs: tabs.map(accessLabel), active: !!r.active, last_sign_in: r.last_login_at, created_by: r.created_by };
        }),
      };
    },
  },
  {
    name: 'activity', tab: null, area: 'Activity',
    description: 'Activity log: what was done in the ERP and by whom. Owner / Admin see everyone; an employee sees only their own work.',
    props: { period: periodProp('today'), person: { type: 'string', description: 'Only this person (Owner / Admin only, optional)' } },
    run: (db, i, scope) => {
      const p = asPeriod(i.period, 'today');
      const [from, to] = periodRange(p);
      const cols = new Set(all(db, `PRAGMA table_info(audit_logs)`).map((c) => c.name));
      const hasBy = cols.has('done_by');
      const person = scope.full ? str(i.person, 80) : scope.who;
      if (!scope.full && !hasBy) return { period: PERIOD_LABEL[p], actions: 0, recent: [] };
      const where = `date(created_at, 'localtime') BETWEEN ? AND ? ${person && hasBy ? `AND done_by LIKE ? ESCAPE '\\'` : ''}`;
      const args = [from, to, ...(person && hasBy ? [scope.full ? like(person) : person] : [])];
      const count = one(db, `SELECT COUNT(*) AS c FROM audit_logs WHERE ${where}`, ...args).c ?? 0;
      const byPerson = scope.full && hasBy ? all(db, `SELECT IFNULL(done_by, 'Unknown') AS person, COUNT(*) AS actions FROM audit_logs WHERE ${where} GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, ...args) : [];
      const recent = all(db, `SELECT ${hasBy ? 'done_by,' : ''} summary, datetime(created_at, 'localtime') AS at FROM audit_logs WHERE ${where} ORDER BY id DESC LIMIT 8`, ...args);
      return { period: PERIOD_LABEL[p], person: person || null, actions: count, by_person: byPerson, recent };
    },
  },
];

export function canUseTool(scope: AssistantScope, tab: ToolTab): boolean {
  if (scope.full) return true;
  if (tab === null) return true;
  if (tab === 'admin') return false;
  return scope.tabs.includes(tab);
}
export const toolsFor = (scope: AssistantScope) => TOOLS.filter((t) => canUseTool(scope, t.tab));

/** Run one data tool for this person – refuses tools outside their access (also used for Claude's tool calls). */
export function runTool(db: Db, scope: AssistantScope, name: string, input: Record<string, unknown> = {}): unknown {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { error: `Unknown tool ${name}` };
  if (!canUseTool(scope, t.tab)) return { error: `No access: this login cannot see ${t.area}.` };
  return t.run(db, input ?? {}, scope);
}

/** What this person may ask about, in words */
export function scopeAreas(scope: AssistantScope): string[] {
  if (scope.full) return [...ACCESS_TABS.filter((t) => t.id !== 'whatsapp').map((t) => t.label), 'Staff logins', 'Everyone’s activity'];
  return ACCESS_TABS.filter((t) => t.id !== 'whatsapp' && scope.tabs.includes(t.id)).map((t): string => t.label).concat('Your own activity');
}

// ---------------------------------------------------------------- built-in engine (free, works offline)
/*
 * How it understands a question:
 *  1. fix small spelling mistakes against the ERP's own words ("purchse ordr" → "purchase order")
 *  2. find the topic(s): purchase orders, damaged goods, sales, stock … (most specific topic wins)
 *  3. find the time ("this month", "yesterday" …), a name ("of cement", "named Bharat"), and the kind of question
 *     (yes / no – "is there any…", pending, how much, which / who)
 *  4. read the data with the same tools as the AI, then reply in plain sentences – the answer first, details after.
 */
const INTENTS: Array<{ tool: string; re: RegExp }> = [
  { tool: 'damage_and_returns', re: /\b(damage[ds]?|damaging|broken|defect\w*|faulty|credit ?notes?|debit ?notes?|cn|returns? to (the )?vendors?|returned to|purchase returns?|short(age)? (received|supply|delivered)|rejected|replacement)\b/ },
  { tool: 'staff_logins', re: /\b(staff|employees?|logins?|users?|team|workers?|who (can|has) access)\b/ },
  { tool: 'activity', re: /\b(activity|activities|what (did|was|has|have)|happened|going on|who did|work done|done today|history|log|updates?)\b/ },
  { tool: 'quotations', re: /\b(quotes?|quotations?|rfq)\b/ },
  { tool: 'purchase_orders', re: /\b(purchase orders?|p\.?o\.?s?|overdue orders?|orders? (to|pending|open)|open orders?|late orders?|pending orders?)\b/ },
  { tool: 'purchase_bills', re: /\b(purchase bills?|purchases?|bought|buying|payables?|owe|owed|dues?|outstanding|pay (to )?vendors?|supplier payments?|spent|spend)\b/ },
  { tool: 'goods_receipts', re: /\b(receiv(e|ed|ing)|receipts?|grns?|deliver(y|ies|ed)|check(ed)? in|arrived|inward)\b/ },
  { tool: 'production', re: /\b(production|produc(e|ed)|manufactur\w*|made|making|journals?|bom)\b/ },
  { tool: 'stock', re: /\b(stocks?|inventory|reorder|low|running out|shortage|on hand|in hand|available|availability|quantity|qty|godown|stores?)\b|\b(do|does|did|whether|if) we (still )?(have|got) (any )?(?!to\b|a look\b)[a-z]{3,}/ },
  { tool: 'sales', re: /\b(sales?|sold|sell|selling|invoices?|customers?|revenue|estimates?|receivables?|earned|income)\b/ },
  { tool: 'business_report', re: /\b(reports?|gst|tax|profit|month by month|trend|compare|comparison)\b/ },
  { tool: 'vendors', re: /\b(vendors?|suppliers?)\b/ },
];
const PERIOD_WORDS: Array<[RegExp, Period]> = [
  [/\b(today|todays|today's|now)\b/, 'today'], [/\byesterday\b/, 'yesterday'], [/\b(last|previous) week\b/, 'last_week'],
  [/\b(this|current) week\b/, 'this_week'], [/\b(last|previous) month\b/, 'last_month'], [/\b(this|current) month\b|\bmonthly\b/, 'this_month'],
  [/\b(this year|financial year|fy|yearly|annual)\b/, 'this_year'], [/\b(all time|ever|overall|so far|till date|to date)\b/, 'all'],
];
const STOP = new Set(('the a an of for to in on at is are was were what which who how many much show me my our all any list give tell about please with and or from by do does did '
  + 'have has there this that these those current latest recent vendor vendors supplier suppliers customer customers product products stock item items sales sale invoice invoices '
  + 'bill bills purchase purchases today yesterday week month year details detail status total count number waiting pending verification verified approval approved level reorder '
  + 'low open late due dues us we given gave damaged damage credit note notes return returns returned order orders still yet left know want like need see check tell '
  + 'about level levels status position').split(' '));

/** ERP words used to fix spelling mistakes */
const VOCAB = [...new Set(('purchase purchases order orders pending vendor vendors supplier suppliers quotation quotations stock stocks inventory sales invoice invoices customer customers '
  + 'production manufacturing damaged damage credit debit note notes return returns returned received receipt receipts delivery deliveries report reports staff employee employees '
  + 'payment payments outstanding yesterday today month week reorder approval approved verification bills bill owe owed products product quantity available running shortage '
  + 'estimate estimates activity happened business summary overview broken defective rejected waiting approve approval anything something already asked question answer understand '
  + 'details explain manufacture produce delivered supplier quantity customers stuck still hello thanks').split(' '))];

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** "is there anu pendings in purchse ordr" → "is there any pending in purchase order" */
export function fixSpelling(text: string): string {
  const fixed: Record<string, string> = { anu: 'any', ani: 'any', pls: 'please', plz: 'please', qty: 'qty', po: 'po', pos: 'pos', grn: 'grn', gst: 'gst', cn: 'cn' };
  return text.replace(/[a-z]+/g, (w) => {
    if (fixed[w]) return fixed[w];
    if (w.length < 4 || VOCAB.includes(w)) return w;
    if (w.endsWith('s') && VOCAB.includes(w.slice(0, -1))) return w.slice(0, -1); // "pendings" → "pending"
    const max = w.length >= 7 ? 2 : 1;
    let best = w; let bestD = max + 1;
    for (const v of VOCAB) { const dd = editDistance(w, v); if (dd < bestD) { best = v; bestD = dd; } }
    return bestD <= max ? best : w;
  });
}

/** Words in the question that may name a vendor / customer / product. strong = quoted or "named / called / of X" */
function searchTerm(msg: string): { term: string; strong: boolean } {
  const q = msg.match(/["“'‘]([^"”'’]{2,40})["”'’]/);
  if (q) return { term: q[1].trim(), strong: true };
  const h = msg.match(/\b(?:do|does|did|whether|if) we (?:still )?(?:have|got) (?:any |enough |some )?(?!to\b)([a-z][\w .&-]{1,30})/i);
  if (h) {
    const w = h[1].split(/\s+/).map((x) => x.replace(/[?.!,]+$/, '')).filter((x) => x && !STOP.has(x.toLowerCase()) && !/^(stock|in|left|available)$/i.test(x));
    if (w.length) return { term: w.slice(0, 3).join(' '), strong: true };
  }
  const m = msg.match(/\b(named|called)\s+([a-z0-9][\w .&-]{1,40})/i)
    ?? msg.match(/\b(of)\s+([a-z0-9][\w .&-]{1,40})/i)
    ?? msg.match(/\b(for|about|from|item|product|vendor|supplier|customer|to)\s+([a-z0-9][\w .&-]{1,40})/i);
  if (!m) return { term: '', strong: false };
  const words = m[2].split(/\s+/).map((w) => w.replace(/[?.!,]+$/, '')).filter((w) => w && !STOP.has(w.toLowerCase()));
  return { term: words.slice(0, 3).join(' '), strong: /^(named|called|of)$/i.test(m[1]) && words.length > 0 };
}

interface Ask { msg: string; yesNo: boolean; pending: boolean; howMuch: boolean; which: boolean; single: boolean }
const bullet = (s: string) => `• ${s}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const isAre = (n: number) => (n === 1 ? 'is' : 'are');
const dmy = (d?: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d ?? '');
const statusWord = (s: string) => s.toLowerCase().replace(/_/g, ' ');
const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
const yes = (a: Ask, s: string) => (a.yesNo ? `Yes – ${s.charAt(0).toLowerCase()}${s.slice(1)}` : s);
const no = (a: Ask, s: string) => (a.yesNo ? `No – ${s.charAt(0).toLowerCase()}${s.slice(1)}` : s);
const more = (shown: number, total: number) => (total > shown ? `…and ${total - shown} more.` : '');

/** Turn the data into a short, friendly reply that answers the question first */
function compose(tool: string, d: any, a: Ask): string {
  if (d?.error) return d.error;
  const L: string[] = [];
  switch (tool) {
    case 'purchase_orders': {
      const open: any[] = d.open_orders;
      if (!d.by_status.length) return no(a, 'There are no purchase orders yet. You can raise one in Buying › Purchase Order.');
      if (!open.length) return no(a, 'Nothing is pending – every purchase order has been fully received.');
      const partial = open.filter((o) => o.status === 'PARTIALLY_RECEIVED').length;
      if (/\b(late|overdue|delay(ed)?|behind)\b/.test(a.msg)) {
        const today = new Date().toISOString().slice(0, 10);
        const late = open.filter((o) => o.expected_date && o.expected_date < today);
        if (!late.length) return `None of them – no purchase order is past its expected date. (${plural(open.length, 'order')} ${isAre(open.length)} still pending, all on time.)`;
        return [`**${plural(late.length, 'purchase order')}** ${isAre(late.length)} late:`, ...late.slice(0, 6).map((o) => bullet(`**${o.number}** from ${o.vendor} – expected ${dmy(o.expected_date)}, ${rupees(o.total_amount)}`)), '', 'You may want to follow up with these vendors.'].join('\n');
      }
      L.push(yes(a, `**${plural(open.length, 'purchase order')}** ${isAre(open.length)} still pending delivery, worth **${rupees(sum(open, 'total_amount'))}** in total.`)
        + (partial ? ` ${partial} of them ${partial === 1 ? 'is' : 'are'} partly received.` : '') + (d.late_orders ? ` **${d.late_orders} ${d.late_orders === 1 ? 'is' : 'are'} late.**` : ''));
      L.push('', ...open.slice(0, 6).map((o) => bullet(`**${o.number}** from ${o.vendor} – ${rupees(o.total_amount)}${o.status === 'PARTIALLY_RECEIVED' ? ' (partly received)' : ''}${o.expected_date ? `, expected ${dmy(o.expected_date)}` : ''}`)));
      const m = more(6, open.length); if (m) L.push(m);
      L.push('', 'When the goods arrive, check them in under **Receiving goods**.');
      return L.join('\n');
    }
    case 'damage_and_returns': {
      const dmg: any[] = d.damaged_or_short_received; const cns: any[] = d.credit_notes; const dns: any[] = d.debit_notes;
      const wantsDamage = /damage|broken|defect|faulty|short|rejected|replacement/.test(a.msg) || !/credit|debit|return|\bcn\b/.test(a.msg);
      const wantsCredit = /credit|debit|return|\bcn\b/.test(a.msg) || !wantsDamage;
      if (wantsDamage) {
        if (!dmg.length) L.push(no(a, `No damaged or short goods have been recorded${d.vendor ? ` from “${d.vendor}”` : ''} ${d.period === 'all time' ? 'so far' : d.period}.`));
        else {
          const vendors = [...new Set(dmg.map((r) => r.vendor))];
          L.push(yes(a, `${vendors.length === 1 ? `**${vendors[0]}**` : `**${vendors.length} vendors**`} ${vendors.length === 1 ? 'has' : 'have'} given us damaged or short goods:`).replace(/^Yes – \*\*(.)/, (m, c) => `Yes – **${c.toUpperCase()}`));
          L.push(...dmg.slice(0, 8).map((r) => bullet(`${vendors.length > 1 ? `**${r.vendor}** – ` : ''}${r.product}: ${r.damaged ? `${qtyFmt(r.damaged)} ${r.unit} damaged` : ''}${r.damaged && r.short ? ', ' : ''}${r.short ? `${qtyFmt(r.short)} ${r.unit} short/rejected` : ''} (${r.receipt}, ${dmy(r.date)})${r.credit_note_raised === true ? ' – credit note raised ✓' : r.credit_note_raised === false ? ' – **no credit note yet**' : ''}`)));
          const pendingCn = dmg.filter((r) => r.credit_note_raised === false).length;
          if (pendingCn) L.push(`${plural(pendingCn, 'damaged line')} still ${pendingCn === 1 ? 'has' : 'have'} no credit note – raise one in **Buying › Credit Note**.`);
        }
      }
      if (wantsCredit) {
        if (L.length) L.push('');
        if (!cns.length && !dns.length) L.push(`No credit notes have been made${d.vendor ? ` for “${d.vendor}”` : ''} ${d.period === 'all time' ? 'yet' : d.period}.`);
        if (cns.length) {
          L.push(`We made **${plural(cns.length, 'credit note')}** (goods returned to the vendor), **${rupees(sum(cns, 'total'))}** in total:`);
          L.push(...cns.slice(0, 6).map((c) => bullet(`**${c.number}** – ${c.vendor}, ${rupees(c.total)} on ${dmy(c.date)}${c.reason ? ` · reason: ${c.reason}` : ''}${c.items ? ` · ${c.items}` : ''}`)));
          const m = more(6, cns.length); if (m) L.push(m);
        }
        if (dns.length) {
          L.push(`Debit notes to vendors: ${plural(dns.length, 'note')}, ${rupees(sum(dns, 'total'))}:`);
          L.push(...dns.slice(0, 4).map((c) => bullet(`**${c.number}** – ${c.vendor}, ${rupees(c.total)} on ${dmy(c.date)} · ${c.reason}`)));
        }
      }
      if (d.damaged_hold_stock.length && wantsDamage) L.push('', `In the damaged hold right now: ${d.damaged_hold_stock.map((h: any) => `${h.product} ${qtyFmt(h.qty)} ${h.unit}`).join(', ')}.`);
      return L.join('\n').trim();
    }
    case 'vendors': {
      if (a.pending || /verif|approv|new/.test(a.msg)) {
        const un = d.vendors.filter((v: any) => !v.verified);
        if (!d.waiting_verification) return no(a, `All ${plural(d.total, 'vendor')} are verified – nothing is waiting for approval.`);
        L.push(yes(a, `**${plural(d.waiting_verification, 'vendor')}** ${isAre(d.waiting_verification)} waiting for verification:`));
        L.push(...un.slice(0, 6).map((v: any) => bullet(`${v.name} (${v.code})${v.phone ? ` · ${v.phone}` : ''}`)));
        return L.join('\n');
      }
      if (d.search) {
        if (!d.vendors.length) return `I couldn’t find a vendor matching “${d.search}”. You have ${plural(d.total, 'vendor')} in total.`;
        L.push(d.vendors.length === 1 ? 'Here’s the vendor:' : `I found ${d.vendors.length} vendors matching “${d.search}”:`);
      } else L.push(`You have **${plural(d.total, 'vendor')}** (${d.active} active${d.waiting_verification ? `, ${d.waiting_verification} waiting for verification` : ''}). The latest ones:`);
      L.push(...d.vendors.slice(0, 6).map((v: any) => bullet(`**${v.name}** (${v.code})${v.phone ? ` · ${v.phone}` : ''}${v.gstin ? ` · GSTIN ${v.gstin}` : ''}${v.verified ? '' : ' · not verified yet'}${v.is_active ? '' : ' · inactive'}`)));
      return L.join('\n');
    }
    case 'quotations': {
      if (!d.by_status.length) return no(a, 'There are no quotations yet. Add one in Buying › Quotations.');
      const draft = d.by_status.find((r: any) => r.status === 'DRAFT')?.count ?? 0;
      if (a.pending || /approv/.test(a.msg)) {
        if (!draft) return no(a, 'No quotations are waiting for approval.');
        L.push(yes(a, `**${plural(draft, 'quotation')}** ${isAre(draft)} waiting for approval:`));
        L.push(...d.recent.filter((q: any) => q.status === 'DRAFT').slice(0, 6).map((q: any) => bullet(`**${q.number}** from ${q.vendor} – ${rupees(q.total_amount)} (${dmy(q.date)})`)));
        return L.join('\n');
      }
      L.push(`You have ${d.by_status.map((r: any) => `**${r.count} ${statusWord(r.status)}**`).join(', ')} quotation${sum(d.by_status, 'count') === 1 ? '' : 's'}. The latest:`);
      L.push(...d.recent.slice(0, 5).map((q: any) => bullet(`**${q.number}** from ${q.vendor} – ${rupees(q.total_amount)}, ${statusWord(q.status)} (${dmy(q.date)})`)));
      return L.join('\n');
    }
    case 'purchase_bills': {
      const owed: any[] = d.owed_to_vendors;
      if (a.pending || /owe|due|outstanding|payable|pay\b|unpaid|balance/.test(a.msg)) {
        if (!owed.length) return no(a, `Nothing is due – all credit bills${d.vendor ? ` for “${d.vendor}”` : ''} are paid.`);
        if (owed.length === 1 && d.vendor) L.push(yes(a, `We owe **${owed[0].vendor}** **${rupees(owed[0].owed)}** on credit bills.`));
        else {
          L.push(yes(a, `We owe vendors **${rupees(d.owed_total)}** in total on credit bills${d.vendor ? ` (matching “${d.vendor}”)` : ''}.`));
          L.push(...owed.slice(0, 6).map((v) => bullet(`**${v.vendor}** – ${rupees(v.owed)}`)));
        }
        L.push('', 'Record payments in **Buying › Supplier Ledger**.');
        return L.join('\n');
      }
      if (!d.bills) return no(a, `No purchase bills ${d.period}${d.vendor ? ` for “${d.vendor}”` : ''}.`);
      L.push(`${d.period.charAt(0).toUpperCase()}${d.period.slice(1)} we bought **${rupees(d.total)}**${d.vendor ? ` from “${d.vendor}”` : ''} across ${plural(d.bills, 'bill')} (GST ${rupees(d.gst)}).`);
      if (d.top_vendors.length > 1) L.push('Biggest vendors:', ...d.top_vendors.map((v: any) => bullet(`**${v.vendor}** – ${rupees(v.total)} (${plural(v.bills, 'bill')})`)));
      else L.push(...d.recent_bills.slice(0, 4).map((b: any) => bullet(`**${b.number}** – ${b.vendor}, ${rupees(b.net_payable)} on ${dmy(b.date)}`)));
      if (owed.length) L.push('', `Still to pay on credit bills: **${rupees(d.owed_total)}**.`);
      return L.join('\n');
    }
    case 'goods_receipts': {
      const waitingBills: any[] = d.bills_waiting_for_goods ?? [];
      if (a.pending) {
        if (!waitingBills.length && !d.purchase_orders_waiting_delivery) return no(a, 'Nothing is waiting to be received.');
        L.push(yes(a, `${waitingBills.length ? `**${plural(waitingBills.length, 'purchase bill')}** ${isAre(waitingBills.length)} waiting for the goods to be checked in` : 'No bills are waiting for goods'}${d.purchase_orders_waiting_delivery ? `, and **${plural(d.purchase_orders_waiting_delivery, 'purchase order')}** ${isAre(d.purchase_orders_waiting_delivery)} still to be delivered` : ''}.`));
        L.push(...waitingBills.slice(0, 6).map((b) => bullet(`**${b.number}** – ${b.vendor}, bill ${b.invoice_no}, ${rupees(b.net_payable)} (${dmy(b.date)})`)));
        return L.join('\n');
      }
      if (!d.receipts) L.push(no(a, `No goods were received ${d.period}.`));
      else {
        L.push(yes(a, `We received **${plural(d.receipts, 'delivery', 'deliveries')}** ${d.period}.`));
        L.push(...d.recent.slice(0, 5).map((r: any) => bullet(`**${r.number}** from ${r.vendor} – ${plural(r.items, 'item')} (${dmy(r.date)})`)));
      }
      if (waitingBills.length) L.push('', `${plural(waitingBills.length, 'bill')} ${isAre(waitingBills.length)} still waiting for goods to be checked in.`);
      return L.join('\n');
    }
    case 'production': {
      if (!d.journals) return no(a, `Nothing was produced ${d.period ?? 'yet'}.`);
      L.push(yes(a, `${d.period.charAt(0).toUpperCase()}${d.period.slice(1)} we made ${d.by_product.length === 1 ? `**${qtyFmt(d.by_product[0].qty)} ${d.by_product[0].unit} of ${d.by_product[0].product}**` : `**${d.by_product.length} products**`} in ${plural(d.journals, 'production bill')}, costing **${rupees(d.total_cost)}**.`));
      if (d.by_product.length > 1) L.push(...d.by_product.map((r: any) => bullet(`${r.product} – ${qtyFmt(r.qty)} ${r.unit} (${rupees(r.cost)})`)));
      return L.join('\n');
    }
    case 'stock': {
      if (d.search && d.found.length) {
        for (const p of d.found.slice(0, 4)) {
          const low = p.reorder_level > 0 && p.qty < p.reorder_level;
          L.push(`${p.qty > 0 ? (a.yesNo ? 'Yes – w' : 'W') + `e have **${qtyFmt(p.qty)} ${p.unit}** of **${p.name}**` : `${a.yesNo ? 'No – w' : 'W'}e have **no ${p.name}** in stock`}${low ? ` – that’s below the reorder level of ${qtyFmt(p.reorder_level)}, time to reorder.` : '.'}`);
          if (p.stores.length > 1) L.push(...p.stores.map((s: any) => bullet(`${s.store}: ${qtyFmt(s.qty)}`)));
          else if (p.stores.length === 1) L.push(`It’s all in the ${p.stores[0].store.toLowerCase()}.`);
        }
        return L.join('\n');
      }
      if (d.search && !d.found.length) {
        const n = d.search.replace(/(es|s)$/i, '');
        return `${a.yesNo ? 'No – ' : ''}I couldn’t find any product called “${d.search}” in your item list, so there’s none in stock. ${d.below_reorder_level.length ? `(${plural(d.below_reorder_level.length, 'other item')} ${isAre(d.below_reorder_level.length)} running low – ask “which items are low on stock?”)` : ''}`.trim() || n;
      }
      const low: any[] = d.below_reorder_level;
      if (!low.length) L.push(no(a, `Stock is fine – all ${plural(d.products, 'product')} are at or above their reorder level.`));
      else {
        L.push(yes(a, `**${plural(low.length, 'item')}** ${isAre(low.length)} running low (below the reorder level):`));
        L.push(...low.slice(0, 8).map((p) => bullet(`**${p.name}** – ${qtyFmt(p.qty)} ${p.unit} left (reorder at ${qtyFmt(p.reorder_level)})`)));
        L.push('', 'You can raise a purchase order for these in **Buying**.');
      }
      return L.join('\n');
    }
    case 'sales': {
      if (d.period === undefined) return no(a, 'There are no sales invoices yet.');
      if (/customer/.test(a.msg) && !/sale|sold|invoice|revenue/.test(a.msg)) {
        L.push(`You have **${plural(d.customers, 'customer')}**.`);
        if (d.top_customers.length) L.push(`Top customers ${d.period}:`, ...d.top_customers.map((c: any) => bullet(`**${c.customer}** – ${rupees(c.total)} (${plural(c.invoices, 'invoice')})`)));
        return L.join('\n');
      }
      if (!d.invoices) return no(a, `No sales ${d.period}${d.customer ? ` to “${d.customer}”` : ''} yet.`);
      L.push(yes(a, `${d.period.charAt(0).toUpperCase()}${d.period.slice(1)} we sold **${rupees(d.total)}**${d.customer ? ` to “${d.customer}”` : ''} from ${plural(d.invoices, 'invoice')} (GST ${rupees(d.gst)}).`));
      if (d.top_customers.length > 1) L.push('Top customers:', ...d.top_customers.map((c: any) => bullet(`**${c.customer}** – ${rupees(c.total)}`)));
      else L.push(...d.recent_invoices.slice(0, 4).map((s: any) => bullet(`**${s.number}** – ${s.customer}, ${rupees(s.net_receivable)} (${dmy(s.date)})`)));
      if (d.sales_returns.count) L.push(`Sales returns: ${plural(d.sales_returns.count, 'return')}, ${rupees(d.sales_returns.total)}.`);
      return L.join('\n');
    }
    case 'business_report': {
      const gst = `For GST ${d.gst_period}: we paid **${rupees(d.gst_paid_on_purchases)}** on purchases and collected **${rupees(d.gst_collected_on_sales)}** on sales, so ${d.gst_to_pay >= 0 ? `**${rupees(d.gst_to_pay)} is payable**` : `we have a **credit of ${rupees(-d.gst_to_pay)}**`}.`;
      if (/\b(gst|tax)\b/.test(a.msg) && !/\b(reports?|trend|month by month|compare|comparison|purchases? vs|sales vs|profit)\b/.test(a.msg)) return gst;
      L.push('Here’s how buying and selling compare over the last 6 months:');
      L.push(...d.months.map((m: any) => bullet(`${m.month}: bought ${rupees(m.purchases)}, sold ${rupees(m.sales)}`)));
      L.push('', gst);
      return L.join('\n');
    }
    case 'staff_logins': {
      if (!d.logins.length) return no(a, 'No staff logins have been created yet. Add them in **Settings › Staff logins**.');
      const active = d.logins.filter((u: any) => u.active).length;
      L.push(`There ${isAre(d.logins.length)} **${plural(d.logins.length, 'staff login')}** (${active} active):`);
      L.push(...d.logins.map((u: any) => bullet(`**${u.name}** (@${u.username}), ${u.role}${u.active ? '' : ' – switched off'} · can open ${u.tabs.join(', ') || 'nothing yet'} · ${u.last_sign_in ? `last signed in ${u.last_sign_in}` : 'never signed in'}`)));
      return L.join('\n');
    }
    case 'activity': {
      if (!d.actions) return no(a, `No work has been recorded ${d.period}${d.person ? ` by ${d.person}` : ''}.`);
      L.push(yes(a, `${d.period.charAt(0).toUpperCase()}${d.period.slice(1)} there ${d.actions === 1 ? 'was' : 'were'} **${plural(d.actions, 'action')}**${d.person ? ` by ${d.person}` : ''}.`));
      if (d.by_person?.length > 1) L.push(`By person: ${d.by_person.map((p: any) => `${p.person} (${p.actions})`).join(', ')}.`);
      L.push('Latest:', ...d.recent.slice(0, 6).map((r: any) => bullet(`${r.at?.slice(11, 16) ?? ''} – ${r.done_by && !d.person ? `${r.done_by}: ` : ''}${r.summary}`)));
      return L.join('\n');
    }
  }
  return '';
}

export function suggestionsFor(scope: AssistantScope): string[] {
  const s: string[] = [];
  const can = (tab: ToolTab) => canUseTool(scope, tab);
  if (can('stage1')) s.push('Any pending purchase orders?');
  if (can('sales')) s.push('Sales this month');
  if (can('stage4')) s.push('Which items are low on stock?');
  if (can('stage1')) s.push('How much do we owe vendors?');
  if (can('stage1')) s.push('Which vendors sent damaged goods?');
  if (can('stage3')) s.push('Production this week');
  if (can('reports')) s.push('GST this month');
  if (can('admin')) s.push('Show staff logins');
  s.push(scope.full ? 'What happened today?' : 'What did I do today?');
  return s.slice(0, 8);
}

function helpText(scope: AssistantScope): string {
  return [
    `Hi ${scope.who.split(' ')[0] || 'there'}! 👋 I can answer questions from your live ERP data${scope.full ? ' – you have full access' : ''}.`,
    `Ask me about ${scopeAreas(scope).join(', ')}.`,
    'For example: “any pending purchase orders?”, “which vendor sent damaged goods?”, “how much stock of cement do we have?”',
  ].join('\n');
}

// ---- understanding: precise topic rules first, then the trained model (assistantBrain.ts) for everything else
// The model = the training dataset + everything learned from this company's daily chats (assistantLearning.ts).
// It retrains itself (a few milliseconds) whenever a new wording is learned.
let brainState: { db: Db | null; v: number; brain: Brain; exact: Map<string, { intent: string; sample: string }> } | null = null;
export const brain = () => (brainState ??= { db: null, v: -1, brain: trainBrain(TRAINING, fixSpelling), exact: new Map() }).brain;
function useLearning(db: Db) {
  const v = learnedVersion(db);
  if (brainState && brainState.db === db && brainState.v === v) return;
  const data: Record<string, string[]> = Object.fromEntries(Object.entries(TRAINING).map(([k, xs]) => [k, [...xs]]));
  const exact = new Map<string, { intent: string; sample: string }>();
  for (const r of learnedRows(db)) {
    if (!data[r.intent]) continue;
    data[r.intent].push(r.phrase);
    exact.set(phraseOf(fixSpelling(r.phrase)), { intent: r.intent, sample: r.sample });
  }
  brainState = { db, v, brain: trainBrain(data, fixSpelling), exact };
}
const DATA_INTENTS = new Set([...TOOLS.map((t) => t.name), 'approvals', 'summary']);
const SUMMARY_TOOLS = ['sales', 'purchase_bills', 'stock', 'production'];
const HOWTO_ASK = /\b(how (do|can|should|to|will) (i|we|you)|how to|how i|where (do|can|is|are|to|should)|steps|procedure|process (to|for)|guide me to)\b/;

/** Topics found by the precise word rules (empty when none) */
function topicsOf(msg: string): string[] {
  let hits = INTENTS.filter((x) => x.re.test(msg)).map((x) => x.tool);
  // the most specific topic wins: "which vendor sent damaged goods" is about damage, not the vendor list
  if (hits.includes('damage_and_returns')) hits = hits.filter((h) => !['vendors', 'purchase_bills', 'goods_receipts', 'stock', 'activity'].includes(h) || (h === 'stock' && /\b(stock|inventory)\b/.test(msg) && !/damage/.test(msg)));
  if (hits.length > 1) hits = hits.filter((h) => h !== 'vendors' || /\b(verif|approv|list|all vendors|how many vendors|vendor details|contact|phone|gstin)\b/.test(msg));
  if (hits.includes('purchase_orders') && hits.includes('purchase_bills') && !/\bbills?\b|owe|dues?|payable/.test(msg)) hits = hits.filter((h) => h !== 'purchase_bills');
  if (hits.includes('purchase_orders') && hits.includes('goods_receipts') && !/\bbills?\b/.test(msg)) hits = hits.filter((h) => h !== 'goods_receipts');
  if (hits.includes('activity') && hits.length > 1 && !/\b(activity|log|who did|what did)\b/.test(msg)) hits = hits.filter((h) => h !== 'activity');
  if (hits.includes('sales') && /sales? returns?/.test(msg)) hits = hits.filter((h) => h !== 'damage_and_returns');
  // "anything waiting for approval" with no vendor / quotation named → everything that waits for approval
  if (/\b(approv\w*|verif\w*|sign ?off)\b/.test(msg) && !hits.includes('vendors') && !hits.includes('quotations')) hits = ['approvals', ...hits.filter((h) => h !== 'purchase_orders' || /purchase orders?|\bpos?\b/.test(msg))];
  if (!hits.length && /\b(summary|overview|dashboard|everything|how are we doing|update me|brief me)\b/.test(msg)) hits = ['summary'];
  return [...new Set(hits)].slice(0, 4);
}

/** What the message is about: data topics (rules, then the trained model) and the model's best guess */
function understand(msg: string) {
  const b = brain();
  const ranked = b.classify(msg);
  // a wording learned from earlier chats is recognised exactly – it wins over the word rules
  const ex = brainState?.exact.get(phraseOf(msg));
  if (ex) {
    const t = { intent: ex.intent, p: 1 };
    const data = DATA_INTENTS.has(ex.intent) ? [ex.intent] : [];
    return { topics: data, ruled: data, top: t, ranked: [t, ...ranked.filter((r) => r.intent !== ex.intent)], known: 1, learned: true, sample: ex.sample };
  }
  const top = ranked[0] ?? null;
  const known = b.known(msg);
  const ruled = topicsOf(msg);
  let topics = ruled;
  if (!topics.length && top && DATA_INTENTS.has(top.intent) && top.p >= 0.35 && known >= 0.3) topics = [top.intent];
  return { topics, ruled, top, ranked, known, learned: false, sample: '' };
}

/** The last real question the user asked (skips "thanks", "that's what I asked" …) */
function previousQuestion(history: ChatTurn[]): { text: string; topics: string[] } | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.role !== 'user') continue;
    const m = fixSpelling(h.text.toLowerCase().replace(/\s+/g, ' ').trim());
    const u = understand(m);
    if (u.ruled.length) return { text: h.text, topics: u.ruled };
    if (u.topics.length && u.top && u.top.p >= 0.7 && !/^(and|also|what about|how about|then|but)\b/.test(m)) return { text: h.text, topics: u.topics };
  }
  return null;
}

const timeGreeting = (d = new Date()) => (d.getHours() < 12 ? 'Good morning' : d.getHours() < 17 ? 'Good afternoon' : 'Good evening');
const pick = (seed: string, xs: string[]) => xs[[...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % xs.length];
const JOKES = [
  'Why did the accountant break up with the calculator? It just couldn’t count on it anymore. 😄',
  'My stock count and I have something in common – we both feel better after a reconciliation. 😄',
  'Why don’t invoices ever get lost? Because they always know their due date! 😄',
];

/** Things waiting for an approval: vendors to verify + quotations to approve */
function approvalsAnswer(db: Db, scope: AssistantScope, a: Ask): string {
  const v: any = runTool(db, scope, 'vendors', {});
  const q: any = runTool(db, scope, 'quotations', { status: 'DRAFT' });
  const draft = q.by_status.find((r: any) => r.status === 'DRAFT')?.count ?? 0;
  const un = v.waiting_verification ?? 0;
  if (!un && !draft) return `No – nothing is waiting for approval right now. 👍 All ${plural(v.total, 'vendor')} are verified and no quotations are waiting to be approved.`;
  const L = [`${a.yesNo ? 'Yes – ' : ''}${plural(un + draft, 'item')} ${un + draft === 1 ? 'is' : 'are'} waiting for approval:`];
  if (un) {
    L.push('', `**${plural(un, 'vendor')} to verify** (Buying › Vendors):`);
    L.push(...v.vendors.filter((x: any) => !x.verified).slice(0, 6).map((x: any) => bullet(`${x.name} (${x.code})${x.phone ? ` · ${x.phone}` : ''}`)));
  }
  if (draft) {
    L.push('', `**${plural(draft, 'quotation')} to approve** (Buying › Purchase Order):`);
    L.push(...q.recent.slice(0, 6).map((x: any) => bullet(`${x.number} from ${x.vendor} – ${rupees(x.total_amount)}`)));
  }
  return L.join('\n');
}

/** A vendor / customer / product name word that appears in the question ("bearings" → "bearing"), or '' */
const NAME_SKIP = new Set('steel sheet wire coil heavy duty industrial pvt ltd limited private company traders trading industries enterprises store stores goods items products material materials kit'.split(' '));
function mentionedName(db: Db, table: 'vendors' | 'customers' | 'products', msg: string): string {
  if (!tableExists(db, table)) return '';
  const said = new Set(msg.split(/[^a-z0-9]+/).filter((w) => w.length >= 3).flatMap((w) => [w, w.replace(/(es|s)$/, '')]));
  let best = '';
  for (const r of all(db, `SELECT name FROM ${table} LIMIT 2000`)) {
    const words = String(r.name).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));
    for (const w of words) {
      const base = w.replace(/(es|s)$/, '');
      if ((said.has(w) || said.has(base)) && w.length > best.length && !(NAME_SKIP.has(w) && words.length > 1)) best = w;
    }
  }
  return best;
}

/** Answer data questions for the given topics */
function dataAnswer(db: Db, scope: AssistantScope, message: string, topics: string[], carry: { period?: Period } = {}): string {
  const msg = fixSpelling(message.toLowerCase().replace(/\s+/g, ' ').trim());
  const a: Ask = {
    msg,
    yesNo: /^(is|are|do|does|did|have|has|any|can|was|were|will)\b/.test(msg) || /\b(is there|are there|any )\b/.test(msg),
    pending: /\b(pending|waiting|not (yet )?(received|delivered|paid|approved|done)|yet to|still to|left to|open|due|unpaid|outstanding)\b/.test(msg),
    howMuch: /\bhow (much|many)\b/.test(msg),
    which: /\b(which|who|whom|what)\b/.test(msg),
    single: topics.length === 1,
  };
  let period: Period | undefined = carry.period;
  for (const [re, p] of PERIOD_WORDS) if (re.test(msg)) { period = p; break; }
  let { term, strong } = searchTerm(message);
  const hits = topics.flatMap((t) => (t === 'summary' ? SUMMARY_TOOLS : [t]));

  const parts: string[] = [];
  const blocked: string[] = [];
  for (const tool of [...new Set(hits)]) {
    if (tool === 'approvals') {
      if (!canUseTool(scope, 'stage1')) { blocked.push('Buying'); continue; }
      parts.push(approvalsAnswer(db, scope, a));
      continue;
    }
    const def = TOOLS.find((t) => t.name === tool);
    if (!def) continue;
    if (!canUseTool(scope, def.tab)) { blocked.push(def.area); continue; }
    const input: Record<string, unknown> = {};
    if (period) input.period = period;
    // no "of X / named X" – look for a vendor, customer or product name said anywhere ("do we have bearings?")
    let toolTerm = term; let toolStrong = strong;
    if (!toolTerm) {
      const table = ['vendors', 'purchase_bills', 'damage_and_returns'].includes(tool) ? 'vendors' : tool === 'sales' ? 'customers' : ['stock', 'production'].includes(tool) ? 'products' : null;
      const found = table ? mentionedName(db, table, msg) : '';
      if (found) { toolTerm = found; toolStrong = true; }
    }
    const term2 = toolTerm;
    if (term2) {
      const term = term2;
      if (tool === 'vendors' || tool === 'stock') input.search = term;
      if (tool === 'purchase_bills' || tool === 'damage_and_returns') input.vendor = term;
      if (tool === 'sales') input.customer = term;
      if (tool === 'production') input.product = term;
      if (tool === 'activity' && scope.full) input.person = term;
    }
    try {
      let d: any = runTool(db, scope, tool, input);
      // a loose word that matches nothing (e.g. "waiting for approval") – answer without the filter instead of "nothing found"
      const empty = d && !d.error && ((tool === 'vendors' && !d.vendors.length) || (tool === 'stock' && !d.found.length)
        || (['purchase_bills', 'sales', 'production'].includes(tool) && (d.bills ?? d.invoices ?? d.journals) === 0)
        || (tool === 'damage_and_returns' && !d.damaged_or_short_received.length && !d.credit_notes.length));
      if (toolTerm && empty && !toolStrong) {
        const { search, vendor, customer, product, person, ...rest } = input as any;
        d = runTool(db, scope, tool, rest);
      }
      const text = compose(tool, d, a);
      if (text) parts.push(text);
    } catch (e: any) {
      parts.push(`I couldn’t read ${def.area} just now (${e?.message ?? 'error'}).`);
    }
  }
  if (blocked.length) {
    parts.push(`${parts.length ? 'Also, y' : 'Sorry, y'}our login doesn’t include **${[...new Set(blocked)].join(', ')}**, so I can’t show that. Ask the Owner or Admin to give your login that tab.`);
  }
  return parts.join('\n\n');
}

const label: Record<string, string> = {
  purchase_orders: 'pending purchase orders', approvals: 'things waiting for approval', vendors: 'your vendors', quotations: 'quotations',
  purchase_bills: 'what we owe vendors', damage_and_returns: 'damaged goods and credit notes', goods_receipts: 'goods received', stock: 'stock levels',
  production: 'production', sales: 'sales', business_report: 'GST and the monthly report', staff_logins: 'staff logins', activity: 'today’s activity', summary: 'a business summary',
};

/** Name of a meaning in plain words ("pending purchase orders", "how to add a vendor") */
const topicName = (intent: string) => label[intent] ?? (intent.startsWith('howto_') ? `how to … ${intent.slice(6).replace(/_/g, ' ')}` : intent.replace(/_/g, ' '));
/** Conversation meanings that are safe to learn (not "yes", "more", "that's what I asked" – those depend on context) */
const CHAT_LEARNABLE = new Set(['greeting', 'how_are_you', 'who_are_you', 'capabilities', 'thanks', 'bye', 'joke', 'time_now']);
const LEARNING_ASK = /\b(what (have|did) you (learn|learnt|learned)|how much (have|did) you (learn|learnt|learned)|your (self ?)?learning|self ?learning|learning (report|status|progress)|are you learning|do you learn)\b/;

interface Core {
  text: string;
  intent: string | null;
  outcome: Outcome;
  guesses?: string[];
  /** sure enough of the meaning on its own to keep the wording as a learning candidate */
  confident?: boolean;
  /** learn this wording right away (the person confirmed what they meant) */
  teach?: { text: string; intent: string; source: LearnSource };
}

function learningReport(db: Db, scope: AssistantScope, first: string): string {
  const s = learningStats(db);
  const lines = [
    `🧠 **I learn from every chat, ${first}.** When I miss a question and you ask it again in other words, when you say “yes” to my guess, or when you press 👍 / 👎 under an answer – I remember it and retrain myself straight away.`,
    '',
    `• I’ve learned **${plural(s.learned, 'new way')} of asking** so far${s.today ? ` (${s.today} today)` : ''}`,
    `• **${s.candidates}** more ${s.candidates === 1 ? 'is' : 'are'} waiting – I learn those once they’re asked again`,
    `• Questions I’ve answered: **${s.conversations}**`,
  ];
  if (scope.full) {
    if (s.latest.length) lines.push('', '**Latest things I learned:**', ...s.latest.slice(0, 6).map((r) => bullet(`“${r.phrase}” → ${topicName(r.intent)}`)));
    if (s.not_understood.length) lines.push('', '**Questions I still find hard** (ask them in other words and I’ll learn):', ...s.not_understood.slice(0, 3).map((r) => bullet(`“${r.question.trim()}”${r.times > 1 ? ` – asked ${r.times} times` : ''}`)));
  }
  return lines.join('\n');
}

function builtInCore(db: Db, scope: AssistantScope, message: string, history: ChatTurn[], prevTurn: LoggedTurn | null): Core {
  const msg = fixSpelling(message.toLowerCase().replace(/\s+/g, ' ').trim());
  const first = scope.who.split(' ')[0] || 'there';
  const reply = (text: string, intent: string | null = null, outcome: Outcome = 'chat', extra: Partial<Core> = {}): Core => ({ text, intent, outcome, ...extra });
  if (!msg) return reply(helpText(scope));

  const u = understand(msg);
  const words = msg.split(' ').length;
  if (/^(ok|okay|k|kk|fine|alright|hmm+|got it|i see|noted|cool)[.! ]*$/.test(msg)) return reply(pick(msg, ['👍 Anything else you’d like to check?', 'Alright! Let me know if you need anything else. 🙂']));
  if (LEARNING_ASK.test(msg)) return reply(learningReport(db, scope, first), null, 'learning');
  const chat = u.top && !DATA_INTENTS.has(u.top.intent) && !u.top.intent.startsWith('howto_') && u.top.p >= 0.4 ? u.top.intent : null;
  const sure = !!u.top && u.top.p >= 0.8 && u.known >= 0.6 && !u.learned;

  // 1. "how do I …" → app guide
  if (u.top?.intent.startsWith('howto_') && ((HOWTO_ASK.test(msg) && u.top.p >= 0.25) || (u.top.p >= 0.9 && !u.ruled.length))) {
    return reply(HOWTO[u.top.intent], u.top.intent, 'howto', { confident: sure });
  }
  if (HOWTO_ASK.test(msg)) {
    const h = u.ranked.find((r) => r.intent.startsWith('howto_'));
    if (h && h.p >= 0.15) return reply(HOWTO[h.intent], h.intent, 'howto');
  }

  // 2. conversation (only when no data topic is clearly asked)
  if (chat && (!u.topics.length || (words <= 6 && u.top!.p >= 0.8))) {
    const prev = previousQuestion(history);
    const say = (text: string) => reply(text, chat, 'chat');
    switch (chat) {
      case 'greeting':
        return say(`${timeGreeting()}, ${first}! 👋 How can I help you today?\nYou can ask me things like “any pending purchase orders?”, “anything waiting for approval?” or “sales this month”.`);
      case 'how_are_you':
        return say(pick(msg, [`I’m doing great, thanks for asking, ${first}! 😊 What would you like to check today?`, `All good here and ready to help! 😊 What can I look up for you?`]));
      case 'who_are_you':
        return say(`I’m your **ERP Assistant** 🤖 – built right into this app. I read your live ERP data (only what your login may see) and answer in plain words. I’m not ChatGPT, but I know this ERP inside out – and I keep learning from our chats. Ask me about orders, vendors, stock, sales, production, GST, or how to do something in the app.`);
      case 'capabilities':
        return say(helpText(scope));
      case 'thanks':
        return say(pick(msg, ['You’re welcome! 🙂 Anything else I can check for you?', 'Happy to help! 😊 Just ask if you need anything else.', 'Anytime! 👍']));
      case 'bye':
        return say(`Bye, ${first}! 👋 I’m here whenever you need me.`);
      case 'joke':
        return say(pick(String(Date.now() / 60000 | 0), JOKES));
      case 'time_now': {
        const d = new Date();
        return say(`It’s ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} on ${d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.`);
      }
      case 'repeat':
        if (prev) return reply(`Sorry about that, ${first}! 🙏 You asked: “${prev.text.trim()}”. Here’s the answer:\n\n${dataAnswer(db, scope, prev.text, prev.topics)}`, null, 'followup');
        return reply('Sorry about that! 🙏 Could you ask your question once more, in a few words? For example “anything waiting for approval?” – I’ll learn from it and get it right.', null, 'followup');
      case 'more':
        if (prev) return reply(`Sure! Here are the details:\n\n${dataAnswer(db, scope, prev.text, prev.topics)}`, null, 'followup');
        return reply('Sure – what would you like more details on? For example purchase orders, vendors, stock or sales.', null, 'followup');
      case 'affirm': {
        // "yes" to "Did you want to know about X?" → answer X and remember what that question meant
        const g = prevTurn?.outcome === 'unsure' ? prevTurn.guesses.find((x) => DATA_INTENTS.has(x)) : undefined;
        if (g && prevTurn) {
          return reply(`${dataAnswer(db, scope, prevTurn.question, [g])}\n\n📘 Got it – next time I’ll understand “${prevTurn.question.trim()}” straight away.`, null, 'followup',
            { teach: { text: prevTurn.question, intent: g, source: 'confirmed' } });
        }
        if (prev) return reply(dataAnswer(db, scope, prev.text, prev.topics), null, 'followup');
        return reply('Great! What would you like to know? 🙂', null, 'followup');
      }
      case 'deny':
        return reply(prevTurn?.outcome === 'unsure' ? 'No problem! 👍 Tell me in a few other words what you’re looking for – I’ll learn what you meant.' : 'No problem! 👍 Ask me anytime.', null, 'followup');
    }
  }

  // 3. follow-ups: "and last month?", "what about steel?", "only bharat" → same topic as the last question
  const prev = previousQuestion(history);
  const newPeriod = PERIOD_WORDS.some(([re]) => re.test(msg));
  const followUp = /^(and|also|what about|how about|then|ok and|same for|for|in|only|now|but)\b/.test(msg)
    || (newPeriod && words <= 4) || (/^(late|overdue|today|yesterday)\b/.test(msg) && words <= 3);
  if (!u.ruled.length && prev && followUp) {
    const strip = (t: string) => t.replace(/\b(today|todays|yesterday|now|(this|last|current|previous) (week|month|year)|financial year|all time|so far)\b/gi, ' ');
    let period: Period | undefined;
    if (!newPeriod) for (const [re, p] of PERIOD_WORDS) if (re.test(fixSpelling(prev.text.toLowerCase()))) { period = p; break; }
    const rest = message.replace(/^\s*(and|also|what about|how about|then|ok and|same for|but)\b\s*/i, '');
    return reply(dataAnswer(db, scope, `${strip(prev.text)} ${rest}`.trim(), prev.topics, { period }), null, 'followup');
  }

  // 4. data questions
  // (a learned wording is answered exactly like the clear question it was taught with)
  if (u.topics.length) return reply(dataAnswer(db, scope, u.sample || message, u.topics), u.topics.length === 1 ? u.topics[0] : null, 'data', { confident: sure && !u.ruled.length && u.topics.length === 1 });

  // 5. not sure → suggest the closest topics instead of a dead end (and learn from the answer)
  const guessed = u.ranked.filter((r) => DATA_INTENTS.has(r.intent) && r.p >= 0.12).slice(0, 2).map((r) => r.intent);
  if (guessed.length && u.known >= 0.3) {
    const names = guessed.map((g) => `**${label[g] ?? g}**`);
    return reply(`I’m not completely sure what you mean, ${first}. 🤔 Did you want to know about ${names.join(' or ')}?\nSay **yes** for ${names[0]}, or ask in a few other words – I’ll learn what you meant.`, null, 'unsure', { guesses: guessed });
  }
  return reply(`Hmm, I didn’t quite get that. 🤔 I can help with ${scopeAreas(scope).join(', ')} – or with how to do something in the app.\nTry for example “anything waiting for approval?”, “any pending purchase orders?” or “how do I add a vendor?” – if you ask again in other words, I’ll learn what you meant.`, null, 'miss');
}

const contentWords = (t: string) => new Set(phraseOf(fixSpelling(t.toLowerCase())).split(' ').filter((w) => w.length >= 4 && !STOP.has(w)).map((w) => w.replace(/(ings|ing|ed|es|s)$/, '')));

/**
 * The free built-in engine. Every answer is logged, and the assistant teaches itself from the conversation:
 * a missed question asked again in other words, a "yes" to its guess, 👍 / 👎, and wordings it is sure about.
 */
export function builtInAnswer(db: Db, scope: AssistantScope, message: string, history: ChatTurn[] = []): AssistantReply {
  useLearning(db);
  const by = { who: scope.who, role: scope.role };
  const prevTurn = lastTurn(db, by);
  const c = builtInCore(db, scope, message, history, prevTurn);
  let learned = false;
  let text = c.text;

  if (c.teach) learned = remember(db, c.teach.text, c.teach.intent, c.teach.source);

  // Asked again in other words after a miss / an unsure guess / a 👎 → the first wording meant this
  const teachable = !!c.intent && (c.outcome === 'data' || c.outcome === 'howto' || (c.outcome === 'chat' && CHAT_LEARNABLE.has(c.intent)));
  const lastAsked = [...history].reverse().find((h) => h.role === 'user');
  const sameChat = !lastAsked || phraseOf(lastAsked.text) === prevTurn?.phrase;
  if (teachable && prevTurn && sameChat && prevTurn.phrase !== phraseOf(message) && prevTurn.intent !== c.intent
    && (prevTurn.outcome === 'miss' || prevTurn.outcome === 'unsure' || prevTurn.feedback === -1)) {
    const a = contentWords(prevTurn.question);
    // right after "I didn't get that – ask in other words" the next question is the rephrase (often English after Hinglish: no shared words)
    const related = prevTurn.feedback === -1 || prevTurn.guesses.includes(c.intent!) || prevTurn.secondsAgo <= 180 || [...contentWords(message)].some((w) => a.has(w));
    if (remember(db, prevTurn.question, c.intent!, related ? 'rephrase' : 'self', c.outcome === 'data' ? message : '') && related) {
      learned = true;
      text += `\n\n📘 Got it – next time I’ll understand “${prevTurn.question.trim()}” straight away.`;
    }
  }
  // Sure of the meaning on its own → a learning candidate (learned once the same wording comes again)
  if (c.confident && c.intent) learned = remember(db, message, c.intent, 'self') || learned;

  const id = logTurn(db, by, message, { intent: c.intent, outcome: c.outcome, guesses: c.guesses });
  if (learned) useLearning(db);
  return { reply: text, engine: 'built-in', suggestions: suggestionsFor(scope), id, learned };
}

// ---------------------------------------------------------------- Claude AI engine (optional, needs ANTHROPIC_API_KEY)
export const claudeEnabled = () => !!process.env.ANTHROPIC_API_KEY && process.env.ERP_ASSISTANT_ENGINE !== 'built-in';

function systemPrompt(scope: AssistantScope): string {
  const today = new Date();
  return [
    'You are the ERP Assistant inside a small Indian manufacturing company’s ERP (Buying, Receiving goods, Production, Stock control, Sales, Reports).',
    `You are talking to ${scope.who}, signed in as ${scope.role === 'OWNER' ? 'Owner' : scope.role === 'ADMIN' ? 'Admin' : scope.role === 'MANAGER' ? 'Manager (employee)' : 'Purchase Manager (employee)'}.`,
    scope.full
      ? 'They have full access: every module, staff logins and everyone’s activity.'
      : `They may only see: ${scopeAreas(scope).join(', ')}. If they ask about anything else, say their login does not include it and that the Owner or Admin can give them that tab. Never guess numbers for areas you cannot read.`,
    `Today is ${today.toDateString()}. Amounts are Indian rupees (₹, en-IN grouping). The financial year starts 1 April.`,
    'Answer only from the tool results; call tools for every figure. Keep answers short and plain – a sentence or two, then a few bullet lines (start them with "• ") if useful. Use **bold** for key numbers. No tables, no headings.',
    'You can only read data, not change it. To make changes, tell them which screen to use (e.g. Buying › Purchase Bill, Sales › Sales invoice, Settings › Staff logins).',
  ].join('\n');
}

export async function claudeAnswer(db: Db, scope: AssistantScope, message: string, history: ChatTurn[]): Promise<AssistantReply> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic();
  const allowed = toolsFor(scope);
  const tools = allowed.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: { type: 'object' as const, properties: t.props, required: [] as string[], additionalProperties: false },
  }));
  type Msg = Parameters<typeof client.beta.messages.create>[0]['messages'][number];
  const messages: Msg[] = [];
  for (const h of history.slice(-10)) {
    const role = h.role === 'assistant' ? 'assistant' : 'user';
    if (!messages.length && role === 'assistant') continue; // must start with the user
    const last = messages[messages.length - 1];
    if (last && last.role === role && typeof last.content === 'string') last.content += `\n${h.text}`;
    else messages.push({ role, content: h.text });
  }
  const last = messages[messages.length - 1];
  if (last && last.role === 'user' && typeof last.content === 'string') last.content += `\n${message}`;
  else messages.push({ role: 'user', content: message });

  for (let step = 0; step < 6; step++) {
    const res = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: systemPrompt(scope),
      tools,
      messages,
    });
    if (res.stop_reason === 'refusal') return { reply: 'Sorry, I can’t help with that one.', engine: 'claude', suggestions: suggestionsFor(scope) };
    const uses = res.content.filter((b): b is Extract<typeof b, { type: 'tool_use' }> => b.type === 'tool_use');
    if (res.stop_reason !== 'tool_use' || !uses.length) {
      const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
      return { reply: text || 'I could not find an answer.', engine: 'claude', suggestions: suggestionsFor(scope) };
    }
    messages.push({ role: 'assistant', content: res.content as any });
    messages.push({
      role: 'user',
      content: uses.map((u) => {
        let out: unknown;
        try { out = runTool(db, scope, u.name, (u.input ?? {}) as Record<string, unknown>); } catch (e: any) { out = { error: e?.message ?? 'error' }; }
        const isErr = !!(out as any)?.error;
        return { type: 'tool_result' as const, tool_use_id: u.id, content: JSON.stringify(out).slice(0, 20000), ...(isErr ? { is_error: true } : {}) };
      }),
    });
  }
  return { reply: 'That needed too many steps – please ask a narrower question.', engine: 'claude', suggestions: suggestionsFor(scope) };
}

// ---------------------------------------------------------------- free local AI engine (Ollama, optional)
/*
 * Ollama runs an open AI model on this computer – free, offline, nothing leaves the PC.
 * Install it from ollama.com, then e.g. `ollama pull qwen2.5:7b`. The assistant finds it by itself
 * (or set OLLAMA_MODEL / OLLAMA_URL). The model gets only the tools this person may use.
 */
const OLLAMA_URL = () => (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const PREFERRED = ['qwen3', 'qwen2.5', 'llama3.3', 'llama3.2', 'llama3.1', 'mistral-nemo', 'mistral', 'gemma3', 'phi4'];
let ollamaCache: { at: number; model: string | null } | null = null;

async function fetchJson(url: string, init: RequestInit & { timeoutMs: number }): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), init.timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

/** The local model to use, or null when Ollama is not running (checked at most once a minute) */
export async function localModel(): Promise<string | null> {
  if (process.env.ERP_ASSISTANT_ENGINE === 'built-in') return null;
  if (ollamaCache && Date.now() - ollamaCache.at < 60_000) return ollamaCache.model;
  let model: string | null = null;
  try {
    const tags = await fetchJson(`${OLLAMA_URL()}/api/tags`, { timeoutMs: 1200 });
    const names: string[] = (tags?.models ?? []).map((m: any) => String(m.name || m.model || '')).filter(Boolean);
    const wanted = process.env.OLLAMA_MODEL;
    model = wanted ? (names.find((n) => n === wanted || n.startsWith(`${wanted}:`)) ?? null)
      : (PREFERRED.map((p) => names.find((n) => n.startsWith(p))).find(Boolean) ?? names.find((n) => !/embed/i.test(n)) ?? null);
  } catch { model = null; }
  ollamaCache = { at: Date.now(), model };
  return model;
}
export const resetLocalModelCache = () => { ollamaCache = null; };

export async function localAnswer(db: Db, scope: AssistantScope, message: string, history: ChatTurn[], model: string): Promise<AssistantReply> {
  const tools = toolsFor(scope).map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: { type: 'object', properties: t.props, required: [] as string[] } },
  }));
  const messages: any[] = [
    { role: 'system', content: `${systemPrompt(scope)}\nBe warm and conversational, like a helpful colleague: answer the exact question first (start with Yes / No for yes-no questions), then the key details. Reply in the language the user writes in.` },
    ...history.slice(-10).map((h) => ({ role: h.role, content: h.text })),
    { role: 'user', content: message },
  ];
  for (let step = 0; step < 5; step++) {
    const res = await fetchJson(`${OLLAMA_URL()}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, tools, stream: false, options: { temperature: 0.2 } }),
      timeoutMs: 180_000,
    });
    const msg = res?.message ?? {};
    const calls: any[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (!calls.length) {
      const text = String(msg.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (!text) throw new Error('empty reply');
      return { reply: text, engine: 'local-ai', suggestions: suggestionsFor(scope) };
    }
    messages.push({ role: 'assistant', content: msg.content ?? '', tool_calls: calls });
    for (const c of calls) {
      const name = String(c?.function?.name ?? '');
      let args: any = c?.function?.arguments ?? {};
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
      let out: unknown;
      try { out = runTool(db, scope, name, args && typeof args === 'object' ? args : {}); } catch (e: any) { out = { error: e?.message ?? 'error' }; }
      messages.push({ role: 'tool', tool_name: name, content: JSON.stringify(out).slice(0, 12000) });
    }
  }
  throw new Error('too many steps');
}

/** Which engine answers right now: Claude (key set) → free local AI (Ollama running) → built-in */
export async function activeEngine(): Promise<EngineName> {
  if (claudeEnabled()) return 'claude';
  return (await localModel()) ? 'local-ai' : 'built-in';
}

/** Main entry: the best engine available; any failure falls back to the built-in engine, so the chat always answers. */
export async function askAssistant(db: Db, scope: AssistantScope, message: string, history: ChatTurn[] = []): Promise<AssistantReply> {
  const text = String(message ?? '').trim().slice(0, 1000);
  if (claudeEnabled()) {
    try {
      return await claudeAnswer(db, scope, text, history);
    } catch (e) {
      console.warn('[assistant] Claude unavailable, trying the next engine:', (e as Error)?.message);
    }
  }
  const model = await localModel();
  if (model) {
    try {
      return await localAnswer(db, scope, text, history, model);
    } catch (e) {
      console.warn('[assistant] Local AI unavailable, using the built-in engine:', (e as Error)?.message);
      resetLocalModelCache();
    }
  }
  return builtInAnswer(db, scope, text, history);
}

/** Everything the built-in assistant "knows" – topics and their trigger words, spelling words, data tools and access rules (for export / documentation). */
export function assistantKnowledge() {
  return {
    topics: INTENTS.map((i) => {
      const t = TOOLS.find((x) => x.name === i.tool)!;
      return { topic: i.tool, area: t.area, access: t.tab === 'admin' ? 'Owner / Admin only' : t.tab === null ? 'Everyone signed in (employees: own data only)' : `Owner / Admin, or employees with the “${accessLabel(t.tab)}” tab`, trigger_pattern: i.re.source };
    }),
    time_periods: PERIOD_WORDS.map(([re, p]) => ({ period: p, label: PERIOD_LABEL[p], trigger_pattern: re.source })),
    spelling_vocabulary: VOCAB,
    data_tools: TOOLS.map((t) => ({ name: t.name, area: t.area, description: t.description, inputs: t.props })),
  };
}
