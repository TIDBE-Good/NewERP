import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Printer, ReceiptText, Trash2, UserPlus, X } from 'lucide-react';
import { api } from './api';
import { expiryText } from '../shared/expiryMonth';
import { STATES, fullAddress, stateName } from './states';
import { calcPurchase, r2 } from '../shared/purchaseCalc';
import { ProductPicker, WHOLE, whole } from './PurchaseEntry';
import { gstinCheck } from './VendorOnboarding';
import { KeyboardSelect } from './KeyboardSelect';

/**
 * 5. Sales – customers, the Sales Entry window (same layout as Purchase Entry) and a printable tax invoice.
 * Saving a sale takes the goods out of stock (from the store each item is kept in).
 */

const COMPANY_STATE_CODE = '27';
const PAYMENT_MODES = [
  { v: 'CASH', l: 'Cash' }, { v: 'CREDIT', l: 'Credit' }, { v: 'UPI', l: 'UPI' }, { v: 'CARD', l: 'Card' }, { v: 'BANK_TRANSFER', l: 'Bank transfer' },
];
const GODOWNS = [
  { v: 'FINISHED_GOODS_STORE', l: 'Finished Goods Store' }, { v: 'SPARE_PARTS_STORE', l: 'Spare Parts Store' }, { v: 'RAW_MATERIAL_STORE', l: 'Raw Material Store' },
];
const OTHER_STORES: Record<string, string> = { WIP_LINE: 'Production line', MULTIPLE: 'Several stores' };
const godownLabel = (v: string) => GODOWNS.find((g) => g.v === v)?.l ?? OTHER_STORES[v] ?? v;
/** Where an item is kept – the same store its purchase entry put it in (matches the server). */
const storeForCategory = (c?: string) =>
  c === 'RAW_MATERIAL' ? 'RAW_MATERIAL_STORE' : c === 'SPARE_PART' ? 'SPARE_PARTS_STORE' : c === 'FINISHED_GOOD' ? 'FINISHED_GOODS_STORE' : 'WIP_LINE';
const modeLabel = (v: string) => PAYMENT_MODES.find((m) => m.v === v)?.l ?? v;

const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (s: string) => (s.trim() === '' ? 0 : Number(s));
const dmy = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const NO_BATCH = '__none__';
const fmtDate = (d?: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** Rupees in words, Indian system (lakh / crore). */
export function inWords(amount: number): string {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`);
  const three = (n: number) => [n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred` : '', two(n % 100)].filter(Boolean).join(' ');
  const words = (n: number): string => {
    if (n === 0) return 'Zero';
    const parts: string[] = [];
    const crore = Math.floor(n / 1e7); n %= 1e7;
    const lakh = Math.floor(n / 1e5); n %= 1e5;
    const thousand = Math.floor(n / 1e3); n %= 1e3;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (n) parts.push(three(n));
    return parts.join(' ');
  };
  const rupees = Math.floor(Math.abs(amount));
  const paise = Math.round((Math.abs(amount) - rupees) * 100);
  return `Rupees ${words(rupees)}${paise ? ` and ${two(paise)} Paise` : ''} Only`;
}

const lbl = 'text-xs font-medium text-slate-600 dark:text-slate-400';
const inp = 'w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-sm outline-none focus:border-indigo-500 disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-600 dark:disabled:text-slate-400';
const cell = 'w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-sm outline-none hover:border-slate-300 dark:hover:border-slate-700 focus:border-indigo-500 focus:bg-white dark:focus:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-transparent';
const field = 'w-full rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900';

function Card({ title, help, children, className = '' }: { title: string; help?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm ${className}`}>
      <header className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-4 py-3 sm:px-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          {title}
        </h2>
        {help && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{help}</p>}
      </header>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

/** With GST = indigo, Without GST = slate */
export function BillTypeChip({ gst, className = '' }: { gst: boolean; className?: string }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 align-middle text-[11px] font-semibold ${gst
      ? 'bg-indigo-100 text-indigo-800 ring-1 ring-inset ring-indigo-300 dark:bg-indigo-950/60 dark:text-indigo-200 dark:ring-indigo-800'
      : 'bg-slate-100 text-slate-700 ring-1 ring-inset ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-600'} ${className}`}>
      {gst ? 'With GST' : 'Without GST'}
    </span>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 px-3 py-4 text-center text-sm text-slate-500 dark:text-slate-400">{children}</p>;
}

// ============================================================================
// Customer form (used on the page and from the green + in Sales Entry)
// ============================================================================
const EMPTY_CUSTOMER = { name: '', phone: '', state_code: COMPANY_STATE_CODE, gstin: '', address: '', pincode: '', email: '', contact_person: '', code: '' };

export function CustomerForm({ onSaved, onCancel }: { onSaved: (c: any) => void; onCancel: () => void }) {
  const [c, setC] = useState(EMPTY_CUSTOMER);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const f = (k: keyof typeof c) => ({ value: c[k], onChange: (e: React.ChangeEvent<any>) => setC({ ...c, [k]: e.target.value }), className: field });

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(null); setSaving(true);
        try { onSaved(await api('/api/customers', { method: 'POST', body: JSON.stringify(c) })); }
        catch (x: any) { setErr(x.message); }
        finally { setSaving(false); }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className={lbl}>Customer name *</span><input {...f('name')} required minLength={2} placeholder="Shop / company / person" /></label>
        <label className="block"><span className={lbl}>Phone *</span><input {...f('phone')} required placeholder="+91-98…" /></label>
        <label className="block"><span className={lbl}>State *</span>
          <KeyboardSelect
            className={field}
            ariaLabel="State"
            placeholder="Select state…"
            searchable
            value={c.state_code}
            onChange={(v) => setC({ ...c, state_code: v })}
            options={STATES.map((s) => ({ value: s.code, label: `${s.code} – ${s.name}` }))}
          /></label>
        <label className="block"><span className={lbl}>GSTIN (optional)</span>
          <input {...f('gstin')} maxLength={15} placeholder="Leave empty if not registered"
            onChange={(e) => { const g = e.target.value.toUpperCase(); setC({ ...c, gstin: g, state_code: /^[0-9]{2}/.test(g) && STATES.some((s) => s.code === g.slice(0, 2)) ? g.slice(0, 2) : c.state_code }); }} /></label>
        <label className="block"><span className={lbl}>PIN code</span><input {...f('pincode')} maxLength={6} inputMode="numeric" /></label>
        <label className="block sm:col-span-2"><span className={lbl}>Address</span><input {...f('address')} /></label>
        <label className="block"><span className={lbl}>Email</span><input {...f('email')} type="email" /></label>
        <label className="block"><span className={lbl}>Contact person</span><input {...f('contact_person')} /></label>
        <label className="block"><span className={lbl}>Customer code (optional)</span><input {...f('code')} placeholder="Auto: CUST-001…" maxLength={20} /></label>
      </div>
      {err && <p className="rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300">{err}</p>}
      <div className="flex gap-2">
        <button disabled={saving} className="flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save customer'}</button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-sm">Cancel</button>
      </div>
    </form>
  );
}

// ============================================================================
// The Sales tab
// ============================================================================
export function SalesPage({
  customers, invoices, balances, onNewSale, onOpenInvoice, onCustomerAdded,
}: {
  customers: any[];
  invoices: any[];
  balances: any[];
  onNewSale: (gstBill: boolean) => void;
  onOpenInvoice: (id: number) => void;
  onCustomerAdded: (c: any) => void;
}) {
  const [addCustomer, setAddCustomer] = useState(false);
  const sellable = balances.filter((b) => GODOWNS.some((g) => g.v === b.store) && b.qty > 0);
  const todayTotal = r2(invoices.filter((i) => i.date === today()).reduce((s, i) => s + i.net_receivable, 0));

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Sales Entry" help="Make a bill for a customer – with GST (tax invoice) or without GST. The goods are taken out of stock.">
        <div className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/40 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <button type="button" onClick={() => onNewSale(true)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              <ReceiptText className="h-4 w-4" /> New Sale – With GST
            </button>
            <button type="button" onClick={() => onNewSale(false)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-400 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800">
              <ReceiptText className="h-4 w-4" /> New Sale – Without GST
            </button>
          </div>
          {!customers.length && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">No customers yet – add one with the green + inside Sales Entry.</p>}
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Today’s sales: <strong className="text-slate-800 dark:text-slate-200">₹{money(todayTotal)}</strong></p>
        </div>
        <h3 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Latest sales <span className="font-normal normal-case">(all of them in Sales List)</span></h3>
        {invoices.length === 0 ? <Empty>No sales yet.</Empty> : (
          <div className="space-y-2">
            {invoices.slice(0, 8).map((s) => (
              <button key={s.id} onClick={() => onOpenInvoice(s.id)} title="Open / print invoice"
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800">
                <div className="min-w-0">
                  <div><span className="font-semibold">{s.number}</span> · {s.customer_name} <BillTypeChip gst={!!s.gst_bill} /></div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">{fmtDate(s.date)} · {s.items} item{s.items === 1 ? '' : 's'} · {modeLabel(s.payment_mode)}{s.gst_bill ? ` · ${s.invoice_type === 'INTER_STATE' ? 'IGST' : 'CGST+SGST'}` : ''}</div>
                </div>
                <span className="flex shrink-0 items-center gap-2 font-semibold">₹{money(s.net_receivable)} <Printer className="h-4 w-4 text-slate-400" /></span>
              </button>
            ))}
          </div>
        )}
      </Card>

      <div className="space-y-5">
        <Card title="Customers" help="Who you sell to. Credit sales show as the amount they owe (Dr.).">
          {addCustomer ? (
            <CustomerForm onCancel={() => setAddCustomer(false)} onSaved={(c) => { setAddCustomer(false); onCustomerAdded(c); }} />
          ) : (
            <button onClick={() => setAddCustomer(true)} className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-indigo-300 dark:border-indigo-800 px-3 py-2 text-sm font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40">
              <UserPlus className="h-4 w-4" /> New customer
            </button>
          )}
          <div className="mt-4 space-y-2">
            {customers.length === 0 ? <Empty>No customers yet.</Empty> : customers.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <div><span className="font-semibold">{c.name}</span> <span className="text-slate-400">({c.code})</span></div>
                  <div className="truncate text-xs text-slate-500 dark:text-slate-400">{c.phone} · {stateName(c.state_code)}{c.gstin ? ` · ${c.gstin}` : ' · Not GST registered'}</div>
                </div>
                {c.balance > 0 && <span className="shrink-0 text-xs font-semibold text-amber-700 dark:text-amber-300">₹{money(c.balance)} Dr.</span>}
              </div>
            ))}
          </div>
        </Card>

        <Card title="Stock available to sell" help="What is in the stores you can sell from.">
          {sellable.length === 0 ? <Empty>No stock in the finished goods, spare parts or raw material stores yet.</Empty> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400"><th className="py-1.5">Item</th><th>Store</th><th className="text-right">Qty</th></tr></thead>
              <tbody>
                {sellable.map((b) => (
                  <tr key={`${b.product_id}-${b.store}`} className="border-b border-slate-100 dark:border-slate-800">
                    <td className="py-1.5"><span className="font-medium">{b.sku}</span> <span className="text-slate-500 dark:text-slate-400">{b.product_name}</span></td>
                    <td className="text-slate-600 dark:text-slate-400">{godownLabel(b.store)}</td>
                    <td className="text-right font-medium">{b.qty} {b.unit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

// ============================================================================
// Sales Entry window – same layout as the Purchase Entry bill
// ============================================================================
// No separate Rate: the item is sold at its MRP (filled from the batch's purchase entry, can be changed).
type Row = { product_id: string; description: string; batch: string; qty: string; mrp: string; disc_pct: string; disc_amt: string; gst_rate: string };
const EMPTY_ROW: Row = { product_id: '', description: '', batch: '', qty: '', mrp: '', disc_pct: '', disc_amt: '', gst_rate: '' };

/** Filled in from an estimate (Convert to sale). */
export type SalePreset = {
  estimate_id: number; estimate_number: string; customer_id: number; gst_bill: boolean;
  lines: Array<{ product_id: number; description: string; qty: number; rate: number; disc_pct: number; gst_rate: number }>;
};

export function SalesEntryModal({
  customers, products, balances, onClose, onSaved, onCustomerAdded, gstBill: gstBillStart = true, preset,
}: {
  customers: any[];
  products: any[];
  balances: any[];
  /** true = with GST tax invoice (SI/…), false = without GST sales bill (SB/…) */
  gstBill?: boolean;
  preset?: SalePreset | null;
  onClose: () => void;
  onSaved: (invoice: any) => void;
  onCustomerAdded: (c: any) => void;
}) {
  const presetCustomer = preset ? customers.find((c) => c.id === preset.customer_id) : undefined;
  const [h, setH] = useState({ date: today(), order_no: '', customer_id: preset ? String(preset.customer_id) : '', payment_mode: 'CASH', gstin: presetCustomer?.gstin || '' });
  const [gstBill, setGstBill] = useState(preset ? preset.gst_bill : gstBillStart);
  const [rows, setRows] = useState<Row[]>(() => preset?.lines.length
    ? [...preset.lines.map((l) => ({ ...EMPTY_ROW, product_id: String(l.product_id), description: l.description, qty: String(l.qty), mrp: String(l.rate), disc_pct: l.disc_pct ? String(Math.round(l.disc_pct)) : '', gst_rate: String(Math.round(l.gst_rate)) })), { ...EMPTY_ROW }]
    : [{ ...EMPTY_ROW }]);
  const [extra, setExtra] = useState({ discount: '', freight: '', tcs: '' });
  const [balance, setBalance] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newCustomer, setNewCustomer] = useState(false);
  const [nextNo, setNextNo] = useState('');
  const [batches, setBatches] = useState<any[]>([]);

  // Fill the invoice no. and today's date each time the window opens
  useEffect(() => {
    setH((x) => ({ ...x, date: today() }));
    api('/api/stock/batches').then((bs: any[]) => {
      setBatches(bs);
      // From an estimate: pick the batch when only one usable batch is in stock
      if (preset) setRows((rs) => rs.map((r) => {
        if (!r.product_id || r.batch) return r;
        const usable = bs.filter((b) => String(b.product_id) === r.product_id && b.qty_left > 0 && !(b.expiry_date && b.expiry_date <= today()));
        return usable.length === 1 ? { ...r, batch: usable[0].batch_no || NO_BATCH } : r;
      }));
    }).catch(() => setBatches([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    api(`/api/next-number/${gstBill ? 'sales' : 'sales_nogst'}`).then((r) => setNextNo(r.number)).catch(() => setNextNo(''));
  }, [gstBill]);

  const customer = customers.find((c) => String(c.id) === h.customer_id);
  const interState = customer ? customer.state_code !== COMPANY_STATE_CODE : false;
  const gst = gstinCheck(h.gstin);
  const gstStateBad = !!customer && gst.ok === true && h.gstin.slice(0, 2) !== customer.state_code;

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !newCustomer && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, newCustomer]);

  useEffect(() => {
    setBalance(null);
    if (h.customer_id) api(`/api/customers/${h.customer_id}/balance`).then((r) => setBalance(r.balance)).catch(() => setBalance(null));
  }, [h.customer_id]);

  const productOf = (id: string) => products.find((p) => String(p.id) === id);
  // Sellable stock = what is in the warehouses (not goods still waiting in Receiving, nor the damaged area)
  const stockOf = (id: string) => balances
    .filter((b) => String(b.product_id) === id && ['FINISHED_GOODS_STORE', 'RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'WIP_LINE'].includes(b.store))
    .reduce((s, b) => s + b.qty, 0);
  /** Quantity of this item on earlier rows (so the "left" figure is right when an item is on two rows). */
  const usedBefore = (i: number) => rows.slice(0, i).filter((r) => r.product_id === rows[i].product_id).reduce((s, r) => s + num(r.qty), 0);
  const usedBeforeBatch = (i: number) => rows.slice(0, i).filter((r) => r.product_id === rows[i].product_id && r.batch === rows[i].batch).reduce((s, r) => s + num(r.qty), 0);
  /** Batches of a product that still have stock (from purchase entries), earliest expiry first. */
  const batchesOf = (id: string) => batches.filter((b) => String(b.product_id) === id && b.qty_left > 0);
  const batchOf = (r: Row) => (r.batch ? batches.find((b) => String(b.product_id) === r.product_id && b.batch_no === (r.batch === NO_BATCH ? '' : r.batch)) : undefined);
  const expired = (b?: any) => !!b?.expiry_date && b.expiry_date <= h.date;
  const usedRows = rows.filter((r) => r.product_id);

  const t = useMemo(() => calcPurchase({
    inter_state: interState,
    discount: num(extra.discount), freight: num(extra.freight), tcs: num(extra.tcs),
    lines: rows.map((r) => ({ qty: num(r.qty), rate: num(r.mrp), gst_rate: gstBill ? num(r.gst_rate) : 0, disc_pct: num(r.disc_pct), disc_amt: r.disc_amt.trim() === '' ? null : num(r.disc_amt) })),
  }), [rows, extra, interState, gstBill]);

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const pickProduct = (i: number, id: string) => {
    const p = productOf(id);
    // Picking the product name fills its item code, unit and GST %; with only one batch in stock that batch is picked too
    const usable = batchesOf(id).filter((b) => !expired(b));
    const only = usable.length === 1 ? usable[0] : undefined;
    setRow(i, {
      product_id: id, description: p?.name ?? '', gst_rate: p ? String(Math.round(p.gst_rate)) : '',
      batch: only ? (only.batch_no || NO_BATCH) : '', mrp: only?.mrp ? String(Math.round(only.mrp)) : '',
    });
  };
  // Enter = go to the next box, like Purchase Entry: Customer → Cust. Order No. → GSTIN → Payment Mode → items → charges → Save.
  // Each box opens only when the one before it is done.
  const formRef = useRef<HTMLFormElement>(null);
  const later = (fn: () => void) => setTimeout(fn, 30); // after React shows the newly opened box
  const hasBatches = (r: Row) => !!r.product_id && batchesOf(r.product_id).length > 0;
  const rowDone = (r: Row) => !!r.product_id && (!hasBatches(r) || !!r.batch) && num(r.qty) > 0 && num(r.mrp) > 0;
  const headerDone = !!customer && gst.ok !== false && !gstStateBad && (!h.gstin || h.gstin.length === 15);
  const rowOpen = (i: number) => headerDone && (i === 0 || rowDone(rows[i - 1]));
  const itemsDone = rows.some(rowDone);
  const focusNext = (from: HTMLElement) => {
    const all = [...(formRef.current?.querySelectorAll<HTMLElement>('[data-seq]') ?? [])]
      .map((x, k) => ({ x, k: x.dataset.order ? Number(x.dataset.order) : 100 + k }))
      .sort((a, b) => a.k - b.k)
      .map((o) => o.x);
    const next = all.slice(all.indexOf(from) + 1).find((x) => !(x as HTMLInputElement).disabled);
    next?.focus();
    if (next instanceof HTMLInputElement && next.type !== 'date') next.select();
  };
  const onEnter = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'BUTTON' || !el.dataset.seq) return;
    e.preventDefault();
    const v = (el as HTMLInputElement).value?.trim?.() ?? '';
    if (el.dataset.req && !v) { setErr(`Fill "${el.dataset.seq}" first, then press Enter.`); return; }
    if (el.dataset.seq === 'GSTIN' && !headerDone) { setErr(gstStateBad ? `GSTIN state code does not match the customer's state.` : 'Correct the GSTIN (15 characters) or leave it empty.'); return; }
    setErr(null);
    const row = el.dataset.row != null ? Number(el.dataset.row) : -1;
    // Empty product on a later row = items finished → charges
    if (el.dataset.seq === 'Product Name' && !v && row > 0 && rowDone(rows[row - 1])) {
      later(() => formRef.current?.querySelector<HTMLElement>('[data-seq="Disc"]')?.focus());
      return;
    }
    if (el.dataset.seq === 'Batch No.' && row >= 0 && hasBatches(rows[row]) && !rows[row].batch) { setErr(`Row ${row + 1}: choose the batch (↑ ↓), then press Enter.`); return; }
    // Last box of a row → next row (adds one if needed)
    if (el.dataset.last && row >= 0) {
      if (!rowDone(rows[row])) { setErr(`Row ${row + 1}: enter product, batch, qty and MRP first.`); return; }
      if (row === rows.length - 1) setRows((rs) => [...rs, { ...EMPTY_ROW }]);
      later(() => formRef.current?.querySelector<HTMLElement>(`[data-seq="Product Name"][data-row="${row + 1}"]`)?.focus());
      return;
    }
    later(() => focusNext(el));
  };

  // Picking a batch fills its expiry and the MRP from that batch's purchase entry
  const pickBatch = (i: number, v: string) => {
    const b = batches.find((x) => String(x.product_id) === rows[i].product_id && x.batch_no === (v === NO_BATCH ? '' : v));
    setRow(i, { batch: v, mrp: b?.mrp ? String(Math.round(b.mrp)) : rows[i].mrp });
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!usedRows.length) { setErr('Add at least one item.'); return; }
    if (gst.ok === false) { setErr(gst.msg.replace('✗ ', 'GSTIN: ')); return; }
    if (gstStateBad) { setErr(`GSTIN state code (${h.gstin.slice(0, 2)}) does not match the customer's state (${customer?.state_code}).`); return; }
    if (h.gstin && h.gstin.length !== 15) { setErr('GSTIN must be 15 characters (or leave it empty).'); return; }
    const noBatch = rows.findIndex((r) => r.product_id && !r.batch && batchesOf(r.product_id).length > 0);
    if (noBatch >= 0) { setErr(`Row ${noBatch + 1}: select the batch no.`); return; }
    const old = rows.findIndex((r) => r.product_id && expired(batchOf(r)));
    if (old >= 0) { setErr(`Row ${old + 1}: batch ${rows[old].batch} has expired – choose another batch.`); return; }
    const noMrp = rows.findIndex((r) => r.product_id && num(r.mrp) <= 0);
    if (noMrp >= 0) { setErr(`Row ${noMrp + 1}: enter the MRP.`); return; }
    setSaving(true);
    try {
      const inv = await api('/api/sales-invoices', {
        method: 'POST',
        body: JSON.stringify({
          date: h.date, customer_id: Number(h.customer_id), order_no: h.order_no, payment_mode: h.payment_mode, customer_gstin: h.gstin,
          gst_bill: gstBill, estimate_id: preset?.estimate_id ?? null,
          discount: num(extra.discount), freight: num(extra.freight), tcs: num(extra.tcs),
          lines: usedRows.map((r) => ({
            product_id: Number(r.product_id), description: r.description, batch_no: r.batch && r.batch !== NO_BATCH ? r.batch : null,
            qty: num(r.qty), mrp: num(r.mrp), rate: num(r.mrp),
            disc_pct: num(r.disc_pct), disc_amt: r.disc_amt.trim() === '' ? null : num(r.disc_amt), gst_rate: gstBill ? num(r.gst_rate) : 0,
          })),
        }),
      });
      onSaved(inv);
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setSaving(false);
    }
  };

  const info = (label: string, value?: string) => (
    <div key={label} className="grid grid-cols-[96px_1fr] items-center gap-2">
      <span className={lbl}>{label}</span>
      <input className={inp} value={value || ''} disabled readOnly />
    </div>
  );
  const total = (label: string, value: number, strong?: boolean) => (
    <div key={label} className="flex items-center justify-between gap-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-1">
      <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
      <span className={`tabular-nums ${strong ? 'text-base font-bold text-slate-900 dark:text-slate-100' : 'text-sm font-medium'}`}>{money(value)}</span>
    </div>
  );
  const extraIn = (label: string, k: keyof typeof extra) => (
    <label key={label} className="flex items-center justify-between gap-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-1">
      <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
      <input className="w-24 rounded border border-slate-300 dark:border-slate-700 px-1.5 py-0.5 text-right text-sm tabular-nums outline-none focus:border-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
        type="number" step="0.01" min="0" placeholder="0.00" value={extra[k]} onChange={(e) => setExtra({ ...extra, [k]: e.target.value })} disabled={!itemsDone} data-seq={label} />
    </label>
  );

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form ref={formRef} onSubmit={save} onKeyDown={onEnter} className="w-full max-w-7xl rounded-xl bg-white dark:bg-slate-900 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3">
          <h2 className="flex flex-wrap items-center gap-3 text-base font-semibold text-slate-900 dark:text-slate-100">
            Sales Entry
            <span className="inline-flex rounded-lg border border-slate-300 p-0.5 text-xs dark:border-slate-700" role="group" aria-label="Bill type">
              {[true, false].map((g) => (
                <button key={String(g)} type="button" onClick={() => setGstBill(g)} aria-pressed={gstBill === g}
                  className={`rounded-md px-2.5 py-1 font-semibold ${gstBill === g ? (g ? 'bg-indigo-600 text-white' : 'bg-slate-700 text-white dark:bg-slate-200 dark:text-slate-900') : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                  {g ? 'With GST' : 'Without GST'}
                </button>
              ))}
            </span>
            {preset && <span className="rounded bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200">From estimate {preset.estimate_number}</span>}
          </h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>

        {/* Header – 3 columns like the bill */}
        <div className="grid gap-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-5 py-4 md:grid-cols-3">
          <div className="space-y-2">
            <div className="grid grid-cols-[96px_1fr] items-center gap-2"><span className={lbl}>Invoice No.</span><input className={inp} value={nextNo || (gstBill ? 'Auto (SI/…)' : 'Auto (SB/…)')} disabled readOnly /></div>
            <label className="grid grid-cols-[96px_1fr] items-center gap-2"><span className={lbl}>Invoice Dt. *</span>
              <input className={inp} type="date" value={h.date} max={today()} onChange={(e) => setH({ ...h, date: e.target.value })} required /></label>
            <label className="grid grid-cols-[96px_1fr] items-center gap-2"><span className={lbl}>Cust. Order No.</span>
              <input className={inp} value={h.order_no} onChange={(e) => setH({ ...h, order_no: e.target.value })} placeholder="Customer’s PO (optional)" maxLength={40} disabled={!customer} data-seq="Cust. Order No." data-order="2" /></label>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-[96px_1fr] items-center gap-2"><span className={lbl}>Customer *</span>
              <div className="flex gap-1.5">
                <KeyboardSelect
                  className={inp}
                  ariaLabel="Customer"
                  placeholder="Select customer…"
                  autoFocus
                  value={h.customer_id}
                  onChange={(v) => { const c = customers.find((x) => String(x.id) === v); setH({ ...h, customer_id: v, gstin: c?.gstin || '' }); }}
                  options={customers.map((c) => ({ value: String(c.id), label: `${c.name} (${c.code})` }))}
                />
                <button type="button" onClick={() => setNewCustomer(true)} title="Add a new customer" aria-label="Add a new customer"
                  className="shrink-0 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>
            {info('Address', customer ? fullAddress(customer) : '')}
            {info('Contact No.', customer?.phone)}
            <label className="grid grid-cols-[96px_1fr] items-start gap-2"><span className={`${lbl} pt-1.5`}>GSTIN</span>
              <span>
                <input className={`${inp} font-mono uppercase ${gst.ok === false || gstStateBad ? '!border-red-500' : gst.ok ? '!border-emerald-500' : ''}`}
                  value={h.gstin} onChange={(e) => setH({ ...h, gstin: e.target.value.toUpperCase().replace(/\s/g, '').slice(0, 15) })}
                  placeholder={customer ? 'Not registered (B2C) – type to add' : ''} maxLength={15} disabled={!customer} aria-label="GSTIN" data-seq="GSTIN" data-order="3" />
                {h.gstin && (gst.ok === false || gstStateBad || gst.ok === null) && (
                  <span className="mt-0.5 block text-xs text-red-600 dark:text-red-400">
                    {gst.ok === null ? `${15 - h.gstin.length} more characters` : gstStateBad ? `State ${h.gstin.slice(0, 2)} ≠ customer's state ${customer?.state_code}` : gst.msg}
                  </span>
                )}
              </span></label>
          </div>

          <div className="space-y-2">
            {info('A/c Balance', balance == null ? '' : `₹${money(balance)} Dr.`)}
            <label className="grid grid-cols-[96px_1fr] items-center gap-2"><span className={lbl}>Payment Mode *</span>
              <KeyboardSelect
                className={inp}
                ariaLabel="Payment Mode"
                placeholder="Select payment mode…"
                disabled={!headerDone}
                value={h.payment_mode}
                onChange={(v) => setH({ ...h, payment_mode: v })}
                options={PAYMENT_MODES.map((m) => ({ value: m.v, label: m.l }))}
              /></label>
          </div>
        </div>

        {/* Items */}
        <div className="overflow-x-auto px-5 py-3">
          <table className="w-full min-w-[1200px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-left text-xs text-slate-600 dark:text-slate-400">
                <th className="w-8 px-1.5 py-2">#</th>
                <th className="w-28 px-1.5">Item Code</th>
                <th className="px-1.5">Product Name</th>
                <th className="w-48 px-1.5">Batch No.</th>
                <th className="w-24 px-1.5">Expiry</th>
                <th className="w-14 px-1.5">Unit</th>
                <th className="w-20 px-1.5 text-right">In stock</th>
                <th className="w-20 px-1.5 text-right">Qty</th>
                <th className="w-24 px-1.5 text-right">MRP</th>
                <th className="w-16 px-1.5 text-right">Disc %</th>
                <th className="w-24 px-1.5 text-right">Disc (Amt)</th>
                <th className="w-16 px-1.5 text-right">GST %</th>
                <th className="w-28 px-1.5 text-right">Taxable Value</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const c = t.lines[i];
                const p = productOf(r.product_id);
                const req = !!r.product_id;
                const b = batchOf(r);
                const opts = req ? batchesOf(r.product_id) : [];
                // In stock = what is left in the chosen batch (or the item's total until a batch is picked)
                const left = !req ? 0 : b ? r2(Math.min(b.qty_left - usedBeforeBatch(i), stockOf(r.product_id) - usedBefore(i))) : r2(stockOf(r.product_id) - usedBefore(i));
                const isOld = expired(b);
                const short = req && num(r.qty) > left;
                const open = rowOpen(i);
                const seq = (name: string, extra: Record<string, string> = {}) => ({ 'data-seq': name, 'data-row': String(i), ...extra });
                const on = open && req;
                return (
                  <tr key={i} className="border-b border-slate-200 dark:border-slate-800">
                    <td className="px-1.5 text-slate-500 dark:text-slate-400">{i + 1}</td>
                    <td className="px-1.5 font-mono text-xs text-slate-700 dark:text-slate-300" aria-label={`Item code row ${i + 1}`}>{p?.sku ?? ''}</td>
                    <td><ProductPicker products={products} value={r.description} disabled={!open} allowNew={false}
                      placeholder={open ? 'Press Enter or type…' : ''} note={(x) => `${r2(stockOf(String(x.id)))} in stock`}
                      isDisabled={(x) => stockOf(String(x.id)) <= 0}
                      onType={(v) => setRow(i, { ...EMPTY_ROW, description: v })}
                      onPick={(el, name) => { const x = products.find((q) => q.name === name); if (x) pickProduct(i, String(x.id)); setErr(null); later(() => focusNext(el)); }}
                      seqProps={seq('Product Name', i === 0 ? { 'data-req': '1' } : {})} /></td>
                    <td><KeyboardSelect
                      className={`${cell} ${isOld ? 'text-red-600 dark:text-red-400' : ''}`}
                      ariaLabel={`Batch row ${i + 1}`}
                      placeholder={!req ? '' : opts.length ? 'Select batch…' : 'No batch stock'}
                      disabled={!on || !opts.length}
                      value={r.batch}
                      onChange={(v) => pickBatch(i, v)}
                      options={opts.map((x) => ({
                        value: x.batch_no || NO_BATCH,
                        label: `${x.batch_no || 'No batch'} · ${x.qty_left} left${x.expiry_date ? ` · exp ${expiryText(x.expiry_date)}` : ''}${expired(x) ? ' (expired)' : ''}`,
                        disabled: expired(x),
                      }))}
                    /></td>
                    <td className={`whitespace-nowrap px-1.5 tabular-nums ${isOld ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}`} aria-label={`Expiry row ${i + 1}`}>
                      {b ? (b.expiry_date ? expiryText(b.expiry_date) : '—') : ''}
                    </td>
                    <td className="px-1.5 text-slate-600 dark:text-slate-400">{p?.unit ?? ''}</td>
                    <td className={`px-1.5 text-right tabular-nums ${short ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`} title={short ? 'Not enough stock' : undefined}>{req ? left : ''}</td>
                    <td><input className={`${cell} text-right ${short ? 'text-red-600 dark:text-red-400' : ''}`} {...WHOLE} value={r.qty} onChange={(e) => setRow(i, { qty: whole(e.target.value) })} required={req} disabled={!on} aria-label={`Qty row ${i + 1}`} {...seq('Qty', { 'data-req': '1' })} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE} value={r.mrp} onChange={(e) => setRow(i, { mrp: whole(e.target.value) })} required={req} disabled={!on} aria-label={`MRP row ${i + 1}`} {...seq('MRP', { 'data-req': '1' })} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE} disabled={!on} aria-label={`Disc % row ${i + 1}`} {...seq('Disc %')}
                      value={r.disc_amt.trim() !== '' ? (c.gross ? String(Math.round((c.disc_amt / c.gross) * 100)) : '') : r.disc_pct}
                      onChange={(e) => setRow(i, { disc_pct: whole(e.target.value, 100), disc_amt: '' })} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE} disabled={!on} aria-label={`Disc amount row ${i + 1}`} {...seq('Disc (Amt)')}
                      value={r.disc_amt.trim() !== '' ? r.disc_amt : c.disc_amt ? String(Math.round(c.disc_amt)) : ''}
                      onChange={(e) => setRow(i, { disc_amt: whole(e.target.value), disc_pct: '' })} {...(gstBill ? {} : { 'data-last': '1' })} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE} value={gstBill ? r.gst_rate : (req ? '0' : '')} onChange={(e) => setRow(i, { gst_rate: whole(e.target.value, 28) })} disabled={!on || !gstBill} title={gstBill ? undefined : 'Bill without GST – no tax'} aria-label={`GST % row ${i + 1}`} {...seq('GST %', { 'data-last': '1' })} /></td>
                    <td className="px-1.5 text-right font-medium tabular-nums">{req ? money(c.taxable) : ''}</td>
                    <td>{rows.length > 1 && (
                      <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-red-50 dark:hover:bg-red-900/40 hover:text-red-600 dark:hover:text-red-400" aria-label={`Remove row ${i + 1}`}><Trash2 className="h-4 w-4" /></button>
                    )}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button type="button" onClick={() => setRows([...rows, { ...EMPTY_ROW }])} className="mt-2 inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
            <Plus className="h-3.5 w-3.5" /> Add item
          </button>
        </div>

        {/* Totals – like the bill footer */}
        <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-5 py-3">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-7">
            {total('Taxable Amt', t.taxable_amount)}
            {total('CGST', t.cgst)}
            {total('SGST', t.sgst)}
            {total('IGST', t.igst)}
            {extraIn('Disc', 'discount')}
            {extraIn('Freight', 'freight')}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
            {total('Round Off', t.round_off)}
            {total('Invoice Value', t.invoice_value)}
            {extraIn('IT TCS', 'tcs')}
            {total('Net Receivable', t.net_payable, true)}
          </div>
          {err && <p className="mt-2 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300">{err}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button type="submit" disabled={saving} data-seq="Save" className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save & Print'}</button>
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-5 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">Close</button>
          </div>
        </div>
      </form>

      {newCustomer && (
        <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && setNewCustomer(false)}>
          <div className="mt-16 w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">New customer</h3>
              <button type="button" onClick={() => setNewCustomer(false)} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <CustomerForm onCancel={() => setNewCustomer(false)} onSaved={(c) => { setNewCustomer(false); onCustomerAdded(c); setH((x) => ({ ...x, customer_id: String(c.id) })); }} />
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

// ============================================================================
// Printable tax invoice
// ============================================================================
export function SalesInvoiceView({ invoiceId, onClose }: { invoiceId: number; onClose: () => void }) {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/sales-invoices/${invoiceId}`).then(setS).catch((e) => setErr(e.message)); }, [invoiceId]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const th = 'border border-slate-300 px-1.5 py-1 text-left text-xs font-semibold';
  const td = 'border border-slate-300 px-1.5 py-1 text-sm';
  return createPortal(
    <div className="print-area fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 print:static print:bg-white print:p-0" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="my-6 w-full max-w-4xl rounded-xl bg-white text-slate-900 shadow-xl print:my-0 print:shadow-none">
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <span className="text-sm text-slate-500">Sales invoice</span>
          <div className="flex gap-2">
            <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"><Printer className="h-4 w-4" /> Print / Save as PDF</button>
            <button onClick={onClose} className="rounded p-1 hover:bg-slate-100" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>
        {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {s && (
          <div className="space-y-4 p-6">
            <div className="text-center">
              <div className="text-lg font-bold tracking-wide">{s.gst_bill ? 'TAX INVOICE' : 'SALES BILL (WITHOUT GST)'}</div>
              <div className="text-xs text-slate-500">{s.gst_bill ? (s.reverse_charge ? 'Tax payable on reverse charge: Yes' : 'Tax payable on reverse charge: No') : 'No GST is charged on this bill'}</div>
            </div>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="rounded border border-slate-300 p-3">
                <div className="text-xs font-semibold uppercase text-slate-500">Bill to</div>
                <div className="font-semibold">{s.customer_name} <span className="font-normal text-slate-500">({s.customer_code})</span></div>
                <div>{fullAddress({ address: s.customer_address, state_code: s.customer_state_code, pincode: s.customer_pincode })}</div>
                <div>Phone: {s.customer_phone}</div>
                <div>GSTIN: {s.customer_gstin || 'Unregistered'} · State code {s.customer_state_code}</div>
              </div>
              <div className="rounded border border-slate-300 p-3">
                <div className="grid grid-cols-[110px_1fr] gap-y-0.5">
                  <span className="text-slate-500">Invoice No.</span><strong>{s.number}</strong>
                  <span className="text-slate-500">Invoice Date</span><span>{fmtDate(s.date)}</span>
                  {s.order_no && <><span className="text-slate-500">Cust. Order</span><span>{s.order_no}{s.order_date ? ` · ${fmtDate(s.order_date)}` : ''}</span></>}
                  <span className="text-slate-500">Place of supply</span><span>{stateName(s.customer_state_code)} ({s.customer_state_code})</span>
                  <span className="text-slate-500">Invoice type</span><span>{!s.gst_bill ? 'Without GST' : s.invoice_type === 'INTER_STATE' ? 'Inter State (IGST)' : 'Intra State (CGST + SGST)'}</span>
                  <span className="text-slate-500">Payment</span><span>{modeLabel(s.payment_mode)}</span>
                </div>
              </div>
            </div>
            <table className="w-full border-collapse">
              <thead className="bg-slate-100">
                <tr>
                  <th className={th}>#</th><th className={th}>Item</th><th className={th}>HSN</th><th className={`${th} text-right`}>Qty</th><th className={th}>Unit</th>
                  <th className={`${th} text-right`}>MRP</th><th className={`${th} text-right`}>Disc</th>
                  <th className={`${th} text-right`}>{s.gst_bill ? 'Taxable' : 'Amount'}</th>{!!s.gst_bill && <><th className={`${th} text-right`}>GST %</th><th className={`${th} text-right`}>GST</th></>}
                </tr>
              </thead>
              <tbody>
                {s.lines.map((l: any) => (
                  <tr key={l.id}>
                    <td className={td}>{l.line_no}</td>
                    <td className={td}><div className="font-medium">{l.description}</div><div className="text-xs text-slate-500">{l.item_code}{l.batch_no ? ` · Batch ${l.batch_no}` : ''}{l.expiry_date ? ` · Exp ${expiryText(l.expiry_date)}` : ''}</div></td>
                    <td className={td}>{l.hsn_code}</td>
                    <td className={`${td} text-right`}>{l.qty}</td>
                    <td className={td}>{l.unit}</td>
                    <td className={`${td} text-right`}>{money(l.mrp || l.rate)}</td>
                    <td className={`${td} text-right`}>{l.disc_amt ? money(l.disc_amt) : ''}</td>
                    <td className={`${td} text-right`}>{money(l.taxable)}</td>
                    {!!s.gst_bill && <><td className={`${td} text-right`}>{l.gst_rate}</td>
                    <td className={`${td} text-right`}>{money(l.cgst + l.sgst + l.igst)}</td></>}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2 text-sm">
                <div className="rounded border border-slate-300 p-3"><span className="text-xs font-semibold uppercase text-slate-500">Amount in words</span><div className="font-medium">{inWords(s.net_receivable)}</div></div>
                <div className="text-xs text-slate-500">Goods sent from: {godownLabel(s.godown)}{s.created_by ? ` · Prepared by ${s.created_by}` : ''}</div>
              </div>
              <table className="w-full border-collapse text-sm">
                <tbody>
                  {[
                    ['Taxable amount', s.taxable_amount], ['CGST', s.cgst], ['SGST', s.sgst], ['IGST', s.igst],
                    ['Discount', -s.discount], ['Freight', s.freight], ['Round off', s.round_off], ['Invoice value', s.invoice_value], ['IT TCS', s.tcs],
                  ].filter(([k, v]) => v !== 0 || k === 'Taxable amount' || k === 'Invoice value').map(([k, v]) => (
                    <tr key={k as string}><td className={td}>{k}</td><td className={`${td} text-right`}>{money(v as number)}</td></tr>
                  ))}
                  <tr className="bg-slate-100"><td className={`${td} font-bold`}>Net receivable</td><td className={`${td} text-right text-base font-bold`}>₹{money(s.net_receivable)}</td></tr>
                </tbody>
              </table>
            </div>
            <div className="flex justify-between pt-8 text-xs text-slate-500">
              <span>Customer signature</span><span>Authorised signatory</span>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
