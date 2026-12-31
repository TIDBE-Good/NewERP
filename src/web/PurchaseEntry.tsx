import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PackagePlus, Pencil, Plus, Printer, Trash2, X } from 'lucide-react';
import { api } from './api';
import { ExpiryHint, useExpiry } from './Expiry';
import { fullAddress } from './states';
import { calcPurchase, MAX_ROUND_OFF, r2 } from '../shared/purchaseCalc';
import { DateField, MonthField } from './DateField';
import { expiryText } from '../shared/expiryMonth';
import { KeyboardSelect } from './KeyboardSelect';

const COMPANY_STATE_CODE = '27';
/** Invoice type the supplier bills on – set in the quotation, picked again in the purchase entry. */
export const INVOICE_TYPES = [
  { v: 'CASH', l: 'Cash' }, { v: 'CREDIT', l: 'Credit' }, { v: 'BANK_TRANSFER', l: 'Transfer' }, { v: 'MULTIPLE', l: 'Multiple' },
];
export const invoiceTypeLabel = (v?: string) => INVOICE_TYPES.find((t) => t.v === v)?.l ?? (v || '');

const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (s: string) => (s.trim() === '' ? 0 : Number(s));
/** Item grid takes whole numbers only (no decimals): keeps digits, optional upper limit. */
export const whole = (s: string, max?: number) => {
  const d = s.split('.')[0].replace(/\D/g, '').replace(/^0+(?=\d)/, ''); // drop anything after a decimal point
  return max != null && d !== '' && Number(d) > max ? String(max) : d;
};
export const WHOLE = { type: 'text', inputMode: 'numeric' as const, pattern: '[0-9]*', autoComplete: 'off' };

type Row = { product_id: string; description: string; code: string; batch: string; expiry: string; unit: string; qty: string; mrp: string; rate: string; disc_pct: string; disc_amt: string; gst_rate: string };
const EMPTY_ROW: Row = { product_id: '', description: '', code: '', batch: '', expiry: '', unit: '', qty: '', mrp: '', rate: '', disc_pct: '', disc_amt: '', gst_rate: '' };

/** Item code like SS01: two letters from the name ("Stainless Steel" → SS) + the next number not used yet. */
const makeCode = (name: string, taken: Set<string>) => {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => /^[A-Z]/.test(w));
  const prefix = ((words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 2)) + 'XX').slice(0, 2);
  for (let n = 1; ; n++) {
    const c = prefix + String(n).padStart(2, '0');
    if (!taken.has(c)) return c;
  }
};

const lbl = 'text-xs font-medium text-slate-600 dark:text-slate-400';
const inp = 'w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-sm outline-none focus:border-indigo-500 disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-600 dark:disabled:text-slate-400';
const cell = 'w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-sm outline-none hover:border-slate-300 dark:hover:border-slate-700 focus:border-indigo-500 focus:bg-white dark:focus:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-transparent';

/** Purchase entry window – supplier bill with items, GST, freight, round-off and net payable. */
export function PurchaseEntryModal({
  vendors, products: baseProducts, balances = [], quotations = [], onClose, onSaved, onProductAdded, editId = null,
}: {
  /** Set to open a saved entry for editing */
  editId?: number | null;
  vendors: any[];
  products: any[];
  balances?: any[];
  pos?: any[];
  quotations?: any[];
  onProductAdded?: (p: any) => void;
  onClose: () => void;
  onSaved: (entry: any) => void;
}) {
  const [h, setH] = useState({ date: today(), invoice_no: '', invoice_date: today(), vendor_id: '', payment_mode: '', credit_days: '15', bill_amount: '' });
  const [rows, setRows] = useState<Row[]>([{ ...EMPTY_ROW }]);
  // shortest expiry of each product already in stock – shown under the product on each line
  const expiry = useExpiry(1);
  const expiryOf = (pid?: number | string) => (expiry?.products as any[] | undefined)?.find((x) => String(x.product_id) === String(pid));
  const [extra, setExtra] = useState({ discount: '', freight: '', tcs: '' });
  /** Round off typed by hand ('' = automatic, to the nearest rupee) */
  const [roundOff, setRoundOff] = useState('');
  const [balance, setBalance] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [nextNo, setNextNo] = useState('');
  const [newProduct, setNewProduct] = useState(false);
  const [added, setAdded] = useState<any[]>([]);
  // Products made with F3 show up right away, before the main list reloads
  const products = useMemo(() => [...baseProducts, ...added.filter((a) => !baseProducts.some((b) => b.id === a.id))], [baseProducts, added]);

  const [loaded, setLoaded] = useState(editId == null);

  // New entry: fill the purchase no. and today's date. Edit: load the saved entry into the boxes.
  useEffect(() => {
    if (editId == null) {
      setH((x) => ({ ...x, date: today() }));
      api('/api/next-number/purchase').then((r) => setNextNo(r.number)).catch(() => setNextNo(''));
      return;
    }
    api(`/api/purchase-entries/${editId}`).then((e) => {
      setNextNo(e.number);
      setH({
        date: e.date, invoice_no: e.invoice_no, invoice_date: e.invoice_date, vendor_id: String(e.vendor_id),
        payment_mode: e.payment_mode, credit_days: String(e.credit_days ?? 15), bill_amount: String(e.bill_amount ?? e.net_payable),
      });
      setRows([
        ...e.lines.map((l: any): Row => ({
          ...EMPTY_ROW, product_id: String(l.product_id), description: l.description || '', batch: l.batch_no || '', expiry: l.expiry_date || '',
          qty: String(l.qty), mrp: l.mrp ? String(l.mrp) : '', rate: String(l.rate), gst_rate: String(l.gst_rate),
          disc_pct: l.disc_pct && !(l.disc_amt && Math.abs(l.qty * l.rate * l.disc_pct / 100 - l.disc_amt) > 0.01) ? String(l.disc_pct) : '',
          disc_amt: l.disc_amt && l.disc_amt > 0 && !(l.disc_pct && Math.abs(l.qty * l.rate * l.disc_pct / 100 - l.disc_amt) <= 0.01) ? String(l.disc_amt) : '',
        })),
      ]);
      const ex = (n: number) => (n ? String(n) : '');
      setExtra({ discount: ex(e.discount), freight: ex(e.freight), tcs: ex(e.tcs) });
      // Keep a hand-typed round off: it is one when it differs from the automatic one
      const auto = Math.round(e.invoice_value - e.round_off) - (e.invoice_value - e.round_off);
      setRoundOff(Math.abs(r2(auto) - e.round_off) > 0.001 ? String(e.round_off) : '');
      setLoaded(true);
    }).catch((x) => setErr(x.message));
  }, [editId]);

  const activeVendors = vendors.filter((v) => v.status === 'ACTIVE' || String(v.id) === h.vendor_id);
  const vendor = vendors.find((v) => String(v.id) === h.vendor_id);
  const interState = vendor ? vendor.state_code !== COMPANY_STATE_CODE : false;

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'F3') { e.preventDefault(); setNewProduct(true); return; } // F3 = new product (not the browser's Find)
      if (e.key === 'Escape' && !newProduct) onClose();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, newProduct]);

  // New product saved → put it in the first empty row (or a new row)
  const productCreated = (p: any) => {
    setAdded((a) => [...a, p]);
    setNewProduct(false);
    setRows((rs) => {
      const fill = { ...EMPTY_ROW, product_id: String(p.id), description: p.name, gst_rate: String(Math.round(p.gst_rate)), rate: p.standard_cost ? String(Math.round(p.standard_cost)) : '' };
      const i = rs.findIndex((r) => !r.product_id && !r.description.trim());
      return i >= 0 ? rs.map((r, j) => (j === i ? fill : r)) : [...rs, fill];
    });
    onProductAdded?.(p);
  };

  // Picking a supplier fills the invoice type from their latest quotation
  const pickVendor = (id: string) => {
    const q = quotations.filter((x) => String(x.vendor_id) === id).sort((a, b) => b.id - a.id)[0];
    setH((x) => ({ ...x, vendor_id: id, payment_mode: q?.invoice_type || x.payment_mode }));
  };

  useEffect(() => {
    setBalance(null);
    if (h.vendor_id) api(`/api/vendors/${h.vendor_id}/balance`).then((r) => setBalance(r.balance)).catch(() => setBalance(null));
  }, [h.vendor_id]);

  // Supplier selection unlocks Invoice No. React commits that enabled state
  // after KeyboardSelect handles Enter, so focus it from the committed render.
  useEffect(() => {
    if (!h.vendor_id) return;
    const invoiceNo = formRef.current?.querySelector<HTMLInputElement>('[data-seq="Invoice No."]');
    if (invoiceNo && !invoiceNo.disabled) {
      invoiceNo.focus({ preventScroll: true });
      invoiceNo.select();
    }
  }, [h.vendor_id]);

  const productOf = (id: string) => products.find((p) => String(p.id) === id);
  const stockOf = (productId: number | string) => balances.reduce((sum, b) => sum + (String(b.product_id) === String(productId) ? Number(b.qty) || 0 : 0), 0);
  const roundOffManual = roundOff.trim() !== '' && roundOff.trim() !== '-' && !Number.isNaN(Number(roundOff));
  const roundOffBad = roundOffManual && Math.abs(Number(roundOff)) > MAX_ROUND_OFF;
  const usedRows = rows.filter((r) => r.product_id || r.description.trim());
  const t = useMemo(() => calcPurchase({
    inter_state: interState,
    discount: num(extra.discount), freight: num(extra.freight), tcs: num(extra.tcs),
    round_off: roundOffManual ? Number(roundOff) : null,
    lines: rows.map((r) => ({
      qty: num(r.qty), rate: num(r.rate), gst_rate: num(r.gst_rate),
      disc_pct: num(r.disc_pct), disc_amt: r.disc_amt.trim() === '' ? null : num(r.disc_amt),
    })),
  }), [rows, extra, interState, roundOff]);
  // Bill amount typed from the supplier's bill must equal the calculated Net Payable
  const billDiff = r2(num(h.bill_amount) - t.net_payable);
  const billState: 'empty' | 'ok' | 'bad' = h.bill_amount.trim() === '' ? 'empty' : Math.abs(billDiff) < 0.005 ? 'ok' : 'bad';

  // Keyboard flow: Supplier → Invoice No. → Invoice Dt. → Invoice Type → Bill Amount → items.
  // Each box opens only when the one before it is done. (Purchase Dt. is today's date and can be changed any time.)
  const g = {
    invoiceNo: !!h.vendor_id,
    invoiceDt: !!h.vendor_id && !!h.invoice_no.trim(),
  };
  const afterDates = g.invoiceDt && !!h.invoice_date && !!h.date;
  const g2 = { type: afterDates, bill: afterDates && !!h.payment_mode };
  const headerDone = g2.bill && h.bill_amount.trim() !== '';
  const rowDone = (r: Row) => !!(r.product_id || r.description.trim()) && r.qty !== '' && Number(r.qty) > 0 && r.rate !== '';
  const rowOpen = (i: number) => headerDone && (i === 0 || rowDone(rows[i - 1]));
  const itemsDone = rows.some(rowDone);

  // Enter = go to the next box (does not save). Enter on the Save button saves.
  const formRef = useRef<HTMLFormElement>(null);
  const focusNext = (from: HTMLElement) => {
    // Header boxes carry data-order (their Enter order); everything else follows in screen order
    const all = [...(formRef.current?.querySelectorAll<HTMLElement>('[data-seq]') ?? [])]
      .map((x, i) => ({ x, k: x.dataset.order ? Number(x.dataset.order) : 100 + i }))
      .sort((a, b) => a.k - b.k)
      .map((o) => o.x);
    const next = all.slice(all.indexOf(from) + 1).find((x) => !(x as HTMLInputElement).disabled);
    next?.focus();
    if (next instanceof HTMLInputElement && next.type !== 'date') next.select();
  };
  const later = (fn: () => void) => setTimeout(fn, 30); // after React shows the newly opened box
  const onEnter = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'BUTTON' || !el.dataset.seq) return;
    e.preventDefault();
    const v = (el as HTMLInputElement).value?.trim?.() ?? '';
    if (el.dataset.req && !v) { setErr(`Fill "${el.dataset.seq}" first, then press Enter.`); return; }
    setErr(null);
    const row = el.dataset.row != null ? Number(el.dataset.row) : -1;
    // Empty product on a later row = items finished → jump to the charges / Save
    if (el.dataset.seq === 'Product Name' && !v && row > 0 && rowDone(rows[row - 1])) {
      const first = formRef.current?.querySelector<HTMLElement>('[data-seq="Disc"]');
      later(() => first?.focus());
      return;
    }
    // Last box of a row → next row (adds one if needed)
    if (el.dataset.last && row >= 0) {
      if (!rowDone(rows[row])) { setErr(`Row ${row + 1}: enter product, qty and rate first.`); return; }
      if (row === rows.length - 1) setRows((rs) => [...rs, { ...EMPTY_ROW }]);
      later(() => formRef.current?.querySelector<HTMLElement>(`[data-seq="Product Name"][data-row="${row + 1}"]`)?.focus());
      return;
    }
    later(() => focusNext(el));
  };

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  // Type or pick the product name: a known product fills its own code; a new name gets a random item code
  const typeProduct = (i: number, name: string) => {
    const p = products.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (p && stockOf(p.id) > 0) {
      setRow(i, { product_id: String(p.id), description: p.name, code: '', unit: '', gst_rate: String(Math.round(p.gst_rate)), rate: rows[i].rate || String(Math.round(p.standard_cost)) });
      return;
    }
    if (p) {
      setRow(i, { product_id: '', description: p.name, code: '', unit: p.unit || 'PCS', gst_rate: String(Math.round(p.gst_rate)), rate: rows[i].rate || String(Math.round(p.standard_cost)) });
      return;
    }
    const taken = new Set<string>([...products.map((x) => String(x.sku).toUpperCase()), ...rows.filter((_, j) => j !== i).map((r) => r.code)]);
    const r = rows[i];
    setRow(i, {
      product_id: '', description: name,
      code: name.trim() ? makeCode(name, taken) : '',
      unit: name.trim() ? (r.unit || 'PCS') : '',
      gst_rate: r.product_id ? '18' : (r.gst_rate || (name.trim() ? '18' : '')),
      rate: r.product_id ? '' : r.rate,
    });
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!h.payment_mode) { setErr('Choose an Invoice Type before continuing.'); return; }
    if (h.payment_mode === 'CREDIT' && (!/^\d+$/.test(h.credit_days) || Number(h.credit_days) < 1 || Number(h.credit_days) > 365)) { setErr('Enter Credit Days from 1 to 365.'); return; }
    const noStock = usedRows.find((r) => { const p = products.find((x) => x.name.trim().toLowerCase() === r.description.trim().toLowerCase()); return p && stockOf(p.id) <= 0; });
    if (noStock) { setErr(`${noStock.description} is out of stock and cannot be selected.`); return; }
    if (!usedRows.length) { setErr('Add at least one item.'); return; }
    if (roundOffBad) { setErr(`Round off can be at most ₹${MAX_ROUND_OFF} either way.`); return; }
    if (billState !== 'ok') {
      setErr(`Bill amount ₹${money(num(h.bill_amount))} and total purchase amount (Net Payable) ₹${money(t.net_payable)} must be the same before saving.`);
      return;
    }
    setSaving(true);
    try {
      const entry = await api(editId != null ? `/api/purchase-entries/${editId}` : '/api/purchase-entries', {
        method: editId != null ? 'PUT' : 'POST',
        body: JSON.stringify({
          payment_mode: h.payment_mode,
          credit_days: h.payment_mode === 'CREDIT' ? Number(h.credit_days || 15) : null,
          bill_amount: num(h.bill_amount),
          date: h.date, invoice_no: h.invoice_no, invoice_date: h.invoice_date,
          vendor_id: Number(h.vendor_id),
          discount: num(extra.discount), freight: num(extra.freight), tcs: num(extra.tcs),
          round_off: roundOffManual ? r2(Number(roundOff)) : null,
          lines: usedRows.map((r) => ({
            product_id: r.product_id ? Number(r.product_id) : null,
            new_product: r.product_id ? null : { name: r.description.trim(), sku: r.code, unit: r.unit },
            description: r.description, batch_no: r.batch.trim() || null, expiry_date: r.expiry || null, qty: num(r.qty), mrp: num(r.mrp), rate: num(r.rate),
            disc_pct: num(r.disc_pct), disc_amt: r.disc_amt.trim() === '' ? null : num(r.disc_amt), gst_rate: num(r.gst_rate),
          })),
        }),
      });
      onSaved(entry);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const info = (label: string, value?: string) => (
    <div key={label} className="grid grid-cols-[90px_1fr] items-center gap-2">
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
        type="number" step="0.01" min="0" placeholder="0.00" value={extra[k]} onChange={(e) => setExtra({ ...extra, [k]: e.target.value })}
        disabled={!itemsDone} data-seq={label} />
    </label>
  );

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label={editId != null ? 'Edit purchase entry' : 'New purchase entry'}>
      <form ref={formRef} onSubmit={save} onKeyDown={onEnter} className="w-full max-w-7xl rounded-xl bg-white dark:bg-slate-900 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{editId != null ? `Edit Purchase Entry – ${nextNo}` : 'Purchase Entry'}</h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>

        {/* Header – 3 columns like the bill */}
        <div className="grid gap-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-5 py-4 md:grid-cols-3">
          <div className="space-y-2">
            <div className="grid grid-cols-[90px_1fr] items-center gap-2"><span className={lbl}>Purchase No.</span><input className={inp} value={nextNo || 'Auto (PE/…)'} disabled readOnly /></div>
            <label className="grid grid-cols-[90px_1fr] items-center gap-2"><span className={lbl}>Purchase Dt. *</span>
              <DateField className={inp} value={h.date} max={today()} onChange={(v) => setH({ ...h, date: v })} required /></label>
            <label className="grid grid-cols-[90px_1fr] items-center gap-2"><span className={lbl}>Invoice No. *</span>
              <input className={inp} value={h.invoice_no} onChange={(e) => setH({ ...h, invoice_no: e.target.value })} placeholder="Supplier bill no." maxLength={40} required disabled={!g.invoiceNo} data-seq="Invoice No." data-order="2" data-req="1" /></label>
            <label className="grid grid-cols-[90px_1fr] items-center gap-2"><span className={lbl}>Invoice Dt. *</span>
              <DateField className={inp} value={h.invoice_date} max={h.date} onChange={(v) => setH({ ...h, invoice_date: v })} required disabled={!g.invoiceDt} data-seq="Invoice Dt." data-order="3" data-req="1" /></label>
          </div>

          <div className="space-y-2">
            <label className="grid grid-cols-[90px_1fr] items-center gap-2"><span className={lbl}>Supplier *</span>
              <KeyboardSelect
                className={inp}
                ariaLabel="Supplier"
                placeholder="Select supplier…"
                value={h.vendor_id}
                onChange={pickVendor}
                autoFocus
                advanceTo='[data-seq="Invoice No."]'
                options={activeVendors.map((v) => ({ value: String(v.id), label: `${v.name} (${v.code})` }))}
              /></label>
            {info("Address", vendor ? fullAddress(vendor) : '')}
            {info("Contact No.", vendor?.phone || vendor?.email)}
            {info("GSTIN", vendor ? vendor.gstin || 'Not registered (manual entry)' : '')}
          </div>

          <div className="space-y-2">
            {info("A/c Balance", balance == null ? '' : `₹${money(balance)} Cr.`)}
            {info("Tax Type", vendor ? (interState ? 'Inter State (IGST)' : 'Intra State (CGST + SGST)') : '')}
            <div className="grid grid-cols-2 gap-2">
              <label className="min-w-0 space-y-1"><span className={lbl}>Invoice Type *</span>
                <KeyboardSelect
                  className={inp}
                  ariaLabel="Invoice Type"
                  placeholder="Select invoice type…"
                  disabled={!g2.type}
                  requiredChoice
                  value={h.payment_mode}
                  onChange={(v) => setH({ ...h, payment_mode: v })}
                  options={INVOICE_TYPES.map((t) => ({ value: t.v, label: t.l }))}
                /></label>
              <label className="min-w-0 space-y-1"><span className={lbl}>Credit Days{h.payment_mode === 'CREDIT' ? ' *' : ''}</span>
                <span className="relative block">
                  <input className={`${inp} pr-12`} type="number" min="1" max="365" step="1" value={h.credit_days} onChange={(e) => setH({ ...h, credit_days: e.target.value.replace(/\D/g, '') })} aria-label="Credit days" required={h.payment_mode === 'CREDIT'} disabled={!g2.type || h.payment_mode !== 'CREDIT'} data-seq="Credit Days" data-order="5" data-req={h.payment_mode === 'CREDIT' ? '1' : undefined} />
                  <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs text-slate-500 dark:text-slate-400">days</span>
                </span>
              </label>
            </div>
            <label className="grid grid-cols-[90px_1fr] items-center gap-2"><span className={lbl}>Bill Amount *</span>
              <input className={`${inp} text-right tabular-nums ${billState === 'bad' ? '!border-red-500' : billState === 'ok' ? '!border-emerald-500' : ''}`}
                type="number" step="0.01" min="0" value={h.bill_amount} placeholder="Total on supplier's bill"
                onChange={(e) => setH({ ...h, bill_amount: e.target.value })} required disabled={!g2.bill} data-seq="Bill Amount" data-order="6" data-req="1" /></label>
            {billState === 'ok' && <p className="text-right text-xs font-medium text-emerald-600 dark:text-emerald-400">✓ Matches the total purchase amount</p>}
            {billState === 'bad' && <p className="text-right text-xs font-medium text-red-600 dark:text-red-400">Difference ₹{money(Math.abs(billDiff))} – total is ₹{money(t.net_payable)}</p>}
          </div>
        </div>

        {/* Items */}
        <div className="overflow-x-auto px-5 py-3">
          <table className="w-full min-w-[1220px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-left text-xs text-slate-600 dark:text-slate-400">
                <th className="w-8 px-1.5 py-2">#</th>
                <th className="w-28 px-1.5">Item Code</th>
                <th className="px-1.5">Product Name</th>
                <th className="w-28 px-1.5">Batch No.</th>
                <th className="w-36 px-1.5">Expiry</th>
                <th className="w-14 px-1.5">Unit</th>
                <th className="w-20 px-1.5 text-right">Qty</th>
                <th className="w-24 px-1.5 text-right">MRP</th>
                <th className="w-24 px-1.5 text-right">Rate</th>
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
                const req = !!(r.product_id || r.description.trim());
                const open = rowOpen(i);
                const hasQty = open && req && r.qty !== '' && Number(r.qty) > 0;
                const hasRate = hasQty && r.rate !== '';
                const seq = (name: string, extra: Record<string, string> = {}) => ({ 'data-seq': name, 'data-row': String(i), ...extra });
                return (
                  <tr key={i} className="border-b border-slate-200 dark:border-slate-800">
                    <td className="px-1.5 text-slate-500 dark:text-slate-400">{i + 1}</td>
                    <td className="px-1.5 font-mono text-xs text-slate-700 dark:text-slate-300">
                      {p?.sku ?? r.code}
                      {!p && r.code && <span className="ml-1 rounded bg-emerald-100 dark:bg-emerald-900/50 px-1 font-sans text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">NEW</span>}
                    </td>
                    <td><ProductPicker products={products} value={r.description} disabled={!open} allowNew={false} placeholder={open ? 'Select a product or press F3 to add one…' : ''}
                      note={(x) => `In stock: ${Number(stockOf(x.id).toFixed(3))} ${x.unit || ''}`.trim()}
                      isDisabled={(x) => stockOf(x.id) <= 0}
                      onType={(v) => typeProduct(i, v)}
                      onPick={(el, name) => { typeProduct(i, name); setErr(null); later(() => focusNext(el)); }}
                      seqProps={seq('Product Name', i === 0 ? { 'data-req': '1' } : {})} />
                      {p && Number(p.conversion) > 1 && p.purchase_unit && p.purchase_unit !== p.unit && (
                        <p className="px-1.5 text-[11px] text-indigo-600 dark:text-indigo-300">Purchase conversion: 1 {p.purchase_unit} = {Number(p.conversion)} {p.unit}{Number(r.qty) > 0 ? ` · ${r.qty} ${p.unit} = ${r2(Number(r.qty) / Number(p.conversion))} ${p.purchase_unit}` : ''}</p>
                      )}
                      {p && <ExpiryHint info={expiryOf(p.id)} unit={p.unit} />}</td>
                    <td><input className={cell} value={r.batch} onChange={(e) => setRow(i, { batch: e.target.value.toUpperCase() })} maxLength={40} aria-label={`Batch no row ${i + 1}`} disabled={!(open && req)} {...seq('Batch No.')} /></td>
                    <td><MonthField className={`${cell} ${r.expiry && r.expiry <= h.invoice_date ? '!border-red-500 !text-red-600' : ''}`} value={r.expiry} min={h.invoice_date || undefined}
                      onChange={(v) => setRow(i, { expiry: v })} aria-label={`Expiry row ${i + 1}`} disabled={!(open && req)}
                      title={r.expiry && r.expiry <= h.invoice_date ? 'Already expired on the invoice date' : undefined} {...seq('Expiry')} /></td>
                    <td className="px-1.5 text-slate-600 dark:text-slate-400">{p ? p.unit : r.code ? (
                      <input className={cell} value={r.unit} onChange={(e) => setRow(i, { unit: e.target.value.toUpperCase() })} maxLength={10} aria-label="Unit" disabled={!open} {...seq('Unit', { 'data-req': '1' })} />
                    ) : ''}</td>
                    <td><input className={`${cell} text-right`} {...WHOLE} value={r.qty} onChange={(e) => setRow(i, { qty: whole(e.target.value) })} required={req} disabled={!(open && req)} {...seq('Qty', { 'data-req': '1' })} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE} value={r.mrp} onChange={(e) => setRow(i, { mrp: whole(e.target.value) })} disabled={!hasQty} {...seq('MRP')} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE} value={r.rate} onChange={(e) => setRow(i, { rate: whole(e.target.value) })} required={req} disabled={!hasQty} {...seq('Rate', { 'data-req': '1' })} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE}
                      value={r.disc_amt.trim() !== '' ? (c.gross ? String(Math.round((c.disc_amt / c.gross) * 100)) : '') : r.disc_pct}
                      onChange={(e) => setRow(i, { disc_pct: whole(e.target.value, 100), disc_amt: '' })} disabled={!hasRate} {...seq('Disc %')} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE}
                      value={r.disc_amt.trim() !== '' ? r.disc_amt : c.disc_amt ? String(Math.round(c.disc_amt)) : ''}
                      onChange={(e) => setRow(i, { disc_amt: whole(e.target.value), disc_pct: '' })} disabled={!hasRate} {...seq('Disc (Amt)')} /></td>
                    <td><input className={`${cell} text-right`} {...WHOLE} value={r.gst_rate} onChange={(e) => setRow(i, { gst_rate: whole(e.target.value, 28) })} disabled={!hasRate} {...seq('GST %', { 'data-last': '1' })} /></td>
                    <td className="px-1.5 text-right font-medium tabular-nums">{req ? money(c.taxable) : ''}</td>
                    <td>{rows.length > 1 && (
                      <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-red-50 dark:hover:bg-red-900/40 hover:text-red-600 dark:hover:text-red-400" aria-label={`Remove row ${i + 1}`}><Trash2 className="h-4 w-4" /></button>
                    )}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button type="button" onClick={() => setRows([...rows, { ...EMPTY_ROW }])} disabled={!rowDone(rows[rows.length - 1])} className="mt-2 inline-flex items-center gap-1 disabled:cursor-not-allowed disabled:opacity-40 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
            <Plus className="h-3.5 w-3.5" /> Add item
          </button>
        </div>

        {/* Totals – like the bill footer */}
        <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-5 py-3">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-7">
            {total("Taxable Amt", t.taxable_amount)}
            {total("CGST", t.cgst)}
            {total("SGST", t.sgst)}
            {total("IGST", t.igst)}
            {extraIn("Disc", "discount")}
            {extraIn("Freight", "freight")}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
            <label className={`flex items-center justify-between gap-2 rounded border bg-white dark:bg-slate-900 px-2 py-1 ${roundOffBad ? 'border-red-500' : 'border-slate-200 dark:border-slate-800'}`}
              title={`Leave empty for automatic (nearest rupee). Type your own, up to ₹${MAX_ROUND_OFF} either way (use - for minus).`}>
              <span className="text-xs text-slate-500 dark:text-slate-400">Round Off{roundOffManual && <span className="ml-1 rounded bg-indigo-100 dark:bg-indigo-900/50 px-1 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">EDITED</span>}</span>
              <span className="flex items-center gap-1">
                {roundOffManual && <button type="button" onClick={() => setRoundOff('')} className="rounded px-1 text-[10px] font-medium text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" title="Back to automatic">Auto</button>}
                <input className="w-24 rounded border border-slate-300 dark:border-slate-700 px-1.5 py-0.5 text-right text-sm tabular-nums outline-none focus:border-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                  type="number" step="0.01" min={-MAX_ROUND_OFF} max={MAX_ROUND_OFF} placeholder={t.round_off.toFixed(2)} value={roundOff}
                  onChange={(e) => setRoundOff(e.target.value)} disabled={!itemsDone} data-seq="Round Off" aria-label="Round off" />
              </span>
            </label>
            {total("Invoice Value", t.invoice_value)}
            {extraIn("IT TCS", "tcs")}
            {total("Net Payable", t.net_payable, true)}
          </div>
          {err && <p className="mt-2 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300">{err}</p>}
          <div className="mt-3 flex items-center justify-end gap-2">
            <button type="button" onClick={() => setNewProduct(true)} title="Add a new product (F3)"
              className="mr-auto inline-flex items-center gap-2 rounded-lg border border-emerald-600 px-4 py-2 text-sm font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40">
              <PackagePlus className="h-4 w-4" /> New Product <kbd className="rounded border border-emerald-500/60 px-1 text-[10px] font-semibold">F3</kbd>
            </button>
            <button type="submit" disabled={saving || !loaded} data-seq="Save" className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">{saving ? 'Saving…' : editId != null ? 'Save Changes' : 'Save'}</button>
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-5 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">Close</button>
          </div>
        </div>
      </form>
      {newProduct && <NewProductForm products={products} onCancel={() => setNewProduct(false)} onSaved={productCreated} />}
    </div>,
    document.body,
  );
}

const CATEGORIES = [
  { v: 'RAW_MATERIAL', l: 'Raw material' }, { v: 'SPARE_PART', l: 'Spare part' },
  { v: 'SEMI_FINISHED', l: 'Semi-finished' }, { v: 'FINISHED_GOOD', l: 'Finished good' },
];

/** New product window (F3) – item code is made from the name (SS01 style) and can be changed. */
function NewProductForm({ products, onCancel, onSaved }: { products: any[]; onCancel: () => void; onSaved: (p: any) => void }) {
  const [f, setF] = useState({ name: '', sku: '', category: 'RAW_MATERIAL', unit: 'PCS', hsn_code: '', gst_rate: '18', standard_cost: '', purchase_unit: '', conversion: '' });
  const [codeTouched, setCodeTouched] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const taken = useMemo(() => new Set(products.map((p) => String(p.sku).toUpperCase())), [products]);
  const autoCode = f.name.trim() ? makeCode(f.name, taken) : '';
  const code = codeTouched ? f.sku : autoCode;

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // don't submit the purchase entry behind
    setErr(null);
    const pu = f.purchase_unit.trim(), base = f.unit.trim() || 'PCS';
    const conv = num(f.conversion);
    const convOn = !!pu && pu !== base;
    if (convOn && !(conv > 0)) { setErr(`Purchase conversion: enter how many ${base} are in 1 ${pu}.`); return; }
    if (convOn && conv === 1) { setErr(`1 ${pu} = 1 ${base} – use the same unit, or enter the real count.`); return; }
    setSaving(true);
    try {
      const p = await api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: f.name.trim(), sku: code.trim() || undefined, category: f.category, unit: f.unit.trim() || 'PCS',
          hsn_code: f.hsn_code.trim(), gst_rate: num(f.gst_rate), standard_cost: num(f.standard_cost),
          purchase_unit: convOn ? pu : base, conversion: convOn ? conv : 1,
        }),
      });
      onSaved(p);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const row = 'grid grid-cols-[110px_1fr] items-center gap-2';
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-slate-900/60 p-4 pt-20" role="dialog" aria-modal="true" aria-label="Add product">
      <form onSubmit={save} className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">New Product</h3>
          <button type="button" onClick={onCancel} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-2 px-5 py-4">
          <label className={row}><span className={lbl}>Product Name *</span>
            <input className={inp} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} required autoFocus /></label>
          <label className={row}><span className={lbl}>Item Code</span>
            <input className={`${inp} font-mono`} value={code} placeholder="Made from the name, e.g. SS01" maxLength={20}
              onChange={(e) => { setCodeTouched(true); setF({ ...f, sku: e.target.value.toUpperCase() }); }} /></label>
          <label className={row}><span className={lbl}>Category *</span>
            <KeyboardSelect
              className={inp}
              ariaLabel="Category"
              placeholder="Select category…"
              value={f.category}
              onChange={(v) => setF({ ...f, category: v })}
              options={CATEGORIES.map((c) => ({ value: c.v, label: c.l }))}
            /></label>
          <label className={row}><span className={lbl}>Unit *</span>
            <input className={inp} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value.toUpperCase() })} maxLength={10} placeholder="PCS, KG, SET…" required /></label>
          <div className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 p-2">
            <p className="mb-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300">Purchase Conversion</p>
            <label className={row}><span className={lbl}>Purchase Unit</span>
              <input className={inp} value={f.purchase_unit} onChange={(e) => setF({ ...f, purchase_unit: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} maxLength={10} placeholder={`BOX, CASE… (empty = ${f.unit || 'PCS'})`} /></label>
            {f.purchase_unit.trim() && f.purchase_unit.trim() !== (f.unit.trim() || 'PCS') && (
              <div className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                <span className="w-[110px] shrink-0 text-xs font-medium text-slate-600 dark:text-slate-400">Conversion *</span>
                <span className="whitespace-nowrap">1 {f.purchase_unit} =</span>
                <input className={`${inp} w-24 text-right tabular-nums`} type="number" step="0.001" min="0.001" value={f.conversion} onChange={(e) => setF({ ...f, conversion: e.target.value })} placeholder="e.g. 10" required aria-label="Conversion" />
                <span className="whitespace-nowrap">{f.unit || 'PCS'}</span>
              </div>
            )}
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              {f.purchase_unit.trim() && f.purchase_unit.trim() !== (f.unit.trim() || 'PCS') && num(f.conversion) > 0
                ? `Bought in ${f.purchase_unit}, stocked in ${f.unit || 'PCS'}: 1 ${f.purchase_unit} = ${num(f.conversion)} ${f.unit || 'PCS'}.`
                : 'Leave empty if you buy in the same unit you stock.'}
            </p>
          </div>
          <label className={row}><span className={lbl}>HSN Code</span>
            <input className={inp} value={f.hsn_code} onChange={(e) => setF({ ...f, hsn_code: e.target.value.replace(/\D/g, '') })} maxLength={8} placeholder="Optional, 4–8 digits" /></label>
          <label className={row}><span className={lbl}>GST %</span>
            <KeyboardSelect
              className={inp}
              ariaLabel="GST %"
              placeholder="18%"
              value={f.gst_rate}
              onChange={(v) => setF({ ...f, gst_rate: v })}
              options={['0', '5', '12', '18', '28'].map((g) => ({ value: g, label: `${g}%` }))}
            /></label>
          <label className={row}><span className={lbl}>Rate (₹)</span>
            <input className={inp} type="number" step="0.01" min="0" value={f.standard_cost} onChange={(e) => setF({ ...f, standard_cost: e.target.value })} placeholder="Usual purchase rate" /></label>
          {err && <p className="rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300">{err}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800 px-5 py-3">
          <button type="submit" disabled={saving} className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save Product'}</button>
          <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">Cancel</button>
        </div>
      </form>
    </div>
  );
}


/** Saved purchase entry – read-only form with Print and Edit. */
export function PurchaseEntryView({ entryId, onClose, onEdit }: { entryId: number; onClose: () => void; onEdit: (id: number) => void }) {
  const [e, setE] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/purchase-entries/${entryId}`).then(setE).catch((x) => setErr(x.message)); }, [entryId]);
  useEffect(() => {
    const k = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const dt = (d?: string) => (d ? d.split('-').reverse().join('/') : '');
  const kv = (k: string, v: React.ReactNode) => (
    <div className="grid grid-cols-[110px_1fr] gap-2 py-0.5"><span className="text-slate-500 dark:text-slate-400">{k}</span><span className="font-medium text-slate-900 dark:text-slate-100">{v}</span></div>
  );
  const tot = (k: string, v: number, strong?: boolean) => (
    <div className={`flex justify-between gap-3 py-0.5 ${strong ? 'border-t border-slate-300 dark:border-slate-700 pt-1 text-base font-bold' : ''}`}><span>{k}</span><span className="tabular-nums">{money(v)}</span></div>
  );
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4" onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      <div className="print-area w-full max-w-5xl rounded-xl bg-white dark:bg-slate-900 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Purchase Entry{e ? ` – ${e.number}` : ''}</h2>
          <div className="no-print flex items-center gap-2">
            {e && <button type="button" onClick={() => onEdit(e.id)} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"><Pencil className="h-4 w-4" /> Edit</button>}
            {e && <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"><Printer className="h-4 w-4" /> Print</button>}
            <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>
        {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {!e && !err && <p className="p-5 text-sm text-slate-500">Loading…</p>}
        {e && (
          <div className="space-y-4 px-5 py-4 text-sm">
            <div className="grid gap-4 md:grid-cols-3">
              <div>{kv('Purchase No.', e.number)}{kv('Purchase Dt.', dt(e.date))}{kv('Invoice No.', e.invoice_no)}{kv('Invoice Dt.', dt(e.invoice_date))}</div>
              <div>{kv('Supplier', `${e.vendor_name} (${e.vendor_code})`)}{kv('GSTIN', e.vendor_gstin || 'Not registered')}</div>
              <div>{kv('Tax Type', e.invoice_type === 'INTER_STATE' ? 'Inter State (IGST)' : 'Intra State (CGST + SGST)')}{kv('Invoice Type', invoiceTypeLabel(e.payment_mode))}{kv('Bill Amount', e.bill_amount != null ? `₹${money(e.bill_amount)}` : '—')}</div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] border-collapse">
                <thead>
                  <tr className="border-b border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-left text-xs text-slate-600 dark:text-slate-400">
                    <th className="px-2 py-2">#</th><th className="px-2">Item Code</th><th className="px-2">Product Name</th><th className="px-2">Batch No.</th><th className="px-2">Expiry</th><th className="px-2">Unit</th>
                    <th className="px-2 text-right">Qty</th><th className="px-2 text-right">MRP</th><th className="px-2 text-right">Rate</th>
                    <th className="px-2 text-right">Disc</th><th className="px-2 text-right">GST %</th><th className="px-2 text-right">Taxable Value</th>
                  </tr>
                </thead>
                <tbody>
                  {e.lines.map((l: any) => (
                    <tr key={l.id} className="border-b border-slate-200 dark:border-slate-800">
                      <td className="px-2 py-1.5">{l.line_no}</td><td className="px-2 font-mono text-xs">{l.item_code}</td><td className="px-2">{l.description}</td><td className="px-2 font-mono text-xs">{l.batch_no || '—'}</td><td className="px-2 whitespace-nowrap">{l.expiry_date ? expiryText(l.expiry_date) : '—'}</td><td className="px-2">{l.unit}</td>
                      <td className="px-2 text-right tabular-nums">{l.qty}</td><td className="px-2 text-right tabular-nums">{l.mrp ? money(l.mrp) : ''}</td>
                      <td className="px-2 text-right tabular-nums">{money(l.rate)}</td>
                      <td className="px-2 text-right tabular-nums">{l.disc_amt ? `${money(l.disc_amt)} (${l.disc_pct}%)` : ''}</td>
                      <td className="px-2 text-right tabular-nums">{l.gst_rate}</td><td className="px-2 text-right font-medium tabular-nums">{money(l.taxable)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="ml-auto w-full max-w-xs text-slate-700 dark:text-slate-300">
              {tot('Taxable Amt', e.taxable_amount)}
              {e.cgst ? tot('CGST', e.cgst) : null}{e.sgst ? tot('SGST', e.sgst) : null}{e.igst ? tot('IGST', e.igst) : null}
              {e.discount ? tot('Disc', -e.discount) : null}{e.freight ? tot('Freight', e.freight) : null}
              {e.round_off ? tot('Round Off', e.round_off) : null}
              {tot('Invoice Value', e.invoice_value)}
              {e.tcs ? tot('IT TCS', e.tcs) : null}
              {tot('Net Payable', e.net_payable, true)}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Product Name box with a keyboard list:
 * Enter (or typing / ↓) opens the list, ↑ ↓ move, Enter picks and goes to the next box, Esc closes.
 * A name that is not in the list can still be typed – it becomes a new product.
 */
export function ProductPicker({ products, value, disabled, placeholder, onType, onPick, seqProps, allowNew = true, note, isDisabled }: {
  products: any[]; value: string; disabled: boolean; placeholder: string;
  onType: (v: string) => void; onPick: (el: HTMLInputElement, name: string) => void; seqProps: Record<string, string>;
  /** false = only products from the list (Sales); true = a typed name becomes a new product (Purchase) */
  allowNew?: boolean;
  /** extra text shown at the right of each product, e.g. stock */
  note?: (p: any) => string;
  /** unavailable products remain visible but cannot be picked */
  isDisabled?: (p: any) => boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const q = value.trim().toLowerCase();
  // Match product names from the beginning so a typed prefix only shows products starting with it.
  const exact = products.some((p) => p.name.toLowerCase() === q);
  const items = [...products]
    .filter((p) => !q || p.name.toLowerCase().startsWith(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const isUnavailable = (p: any) => isDisabled?.(p) ?? false;
  const firstAvailable = (start: number, direction: 1 | -1) => {
    for (let i = start; i >= 0 && i < items.length; i += direction) if (!isUnavailable(items[i])) return i;
    return -1;
  };

  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ left: r.left, top: r.bottom + 2, width: Math.max(r.width, 320) });
    setOpen(true);
  };
  // Keep the list under the box when the window scrolls or resizes (scrolling inside the list itself is ignored)
  useEffect(() => {
    if (!open) return;
    const place = (e?: Event) => {
      if (e && listRef.current && e.target instanceof Node && listRef.current.contains(e.target)) return;
      const r = ref.current?.getBoundingClientRect();
      if (r) setPos({ left: r.left, top: r.bottom + 2, width: Math.max(r.width, 320) });
    };
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open]);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' }); }, [hi]);

  // Typing highlights the product with exactly that name, else the first match
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) return;
    typed.current = false;
    const k = items.findIndex((p) => p.name.toLowerCase() === q && !isUnavailable(p));
    setHi(k >= 0 ? k : q ? firstAvailable(0, 1) : -1);
  }, [value]);
  const pick = (p: any) => { if (isUnavailable(p)) return; setOpen(false); setHi(-1); onPick(ref.current!, p.name); };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { show(); setHi(firstAvailable(e.key === 'ArrowDown' ? 0 : items.length - 1, e.key === 'ArrowDown' ? 1 : -1)); return; }
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setHi((h) => firstAvailable(h < 0 ? (d > 0 ? 0 : items.length - 1) : h + d, d));
      return;
    }
    if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); return; }
    if (e.key !== 'Enter') return;
    if (open && hi >= 0 && items[hi]) { e.preventDefault(); e.stopPropagation(); pick(items[hi]); return; }
    // Empty box: Enter shows the list (nothing highlighted – use ↓ ↑). Enter again without choosing = on later rows, items finished → charges
    if (!value.trim() && !open) { e.preventDefault(); e.stopPropagation(); show(); setHi(-1); return; }
    // Unknown names stay in the picker; create products with F3 from Purchase Entry.
    if (exact && isUnavailable(products.find((p) => p.name.toLowerCase() === q))) { e.preventDefault(); e.stopPropagation(); show(); setHi(-1); return; }
    if (!allowNew && value.trim() && !exact) { e.preventDefault(); e.stopPropagation(); show(); setHi(firstAvailable(0, 1)); return; }
    setOpen(false); // typed name / exact name: the form's Enter moves on
  };

  return (
    <>
      <input ref={ref} className={cell} value={value} disabled={disabled} placeholder={placeholder} maxLength={120} autoComplete="off"
        role="combobox" aria-expanded={open} aria-autocomplete="list" aria-label={`Product name row ${Number(seqProps['data-row'] ?? 0) + 1}`}
        onChange={(e) => { typed.current = true; onType(e.target.value); show(); }}
        onClick={() => (open ? setOpen(false) : show())}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown} {...seqProps} />
      {open && pos && createPortal(
        <div ref={listRef} role="listbox" style={{ position: 'fixed', left: pos.left, top: pos.top, width: pos.width }}
          className="z-[70] max-h-64 overflow-y-auto rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 text-sm shadow-xl">
          {items.length === 0 ? (
            <div className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
              {!allowNew ? (value.trim() ? 'No matching product – press F3 to add it' : 'No products yet – press F3 to add a product') : value.trim() ? <>Not in the list – press Enter to add “{value.trim()}” as a new product</> : 'No products yet – type a name or press F3'}
            </div>
          ) : items.map((p, k) => (
            <div key={p.id} data-i={k} role="option" aria-disabled={isUnavailable(p)} aria-selected={k === hi}
              onMouseDown={(e) => { e.preventDefault(); pick(p); }} onMouseEnter={() => { if (!isUnavailable(p)) setHi(k); }}
              className={`flex items-center justify-between gap-3 px-3 py-1.5 ${isUnavailable(p) ? 'cursor-not-allowed text-slate-400 dark:text-slate-600' : `cursor-pointer ${k === hi ? 'bg-indigo-600 text-white' : 'text-slate-800 dark:text-slate-200'}`}`}>
              <span className="truncate">{p.name}</span>
              <span className={`shrink-0 font-mono text-xs ${k === hi ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'}`}>{p.sku} · {p.unit}{note ? ` · ${note(p)}` : ''}</span>
            </div>
          ))}
          <div className="border-t border-slate-200 dark:border-slate-800 px-3 pt-1 text-[11px] text-slate-500 dark:text-slate-400">↑ ↓ to move · Enter to select · Esc to close</div>
        </div>,
        document.body,
      )}
    </>
  );
}
