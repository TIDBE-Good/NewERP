import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen, CalendarClock, Download, FileText, IndianRupee, Pencil, Printer, ReceiptText, Search, Undo2, Users, X, ClipboardList, ArrowRight,
} from 'lucide-react';
import { api } from './api';
import { CostChip, tierOf } from './CostLevels';
import { KeyboardSelect } from './KeyboardSelect';
import { fromMaxDate, maxFilterDate, onRangeDateChange } from './DateField';

/**
 * Purchase book screens for the Buying tab:
 *   Vendors → Purchase Order → Purchase Bill → Credit Note → Supplier Ledger
 */
export type BuySection = 'vendors' | 'orders' | 'bills' | 'returns' | 'ledger' | 'expiry';

export const BUY_SECTIONS: { id: BuySection; label: string; sub: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'vendors', label: 'Vendors', sub: 'Register and approve suppliers', icon: Users },
  { id: 'orders', label: 'Purchase Order', sub: 'Quotation → approve → purchase order', icon: ClipboardList },
  { id: 'bills', label: 'Purchase Bill', sub: 'Supplier bills, what is paid and what is due', icon: ReceiptText },
  { id: 'returns', label: 'Credit Note', sub: 'Goods sent back – credit note against a bill', icon: Undo2 },
  { id: 'ledger', label: 'Supplier Ledger', sub: 'Every bill, return and payment per supplier', icon: BookOpen },
  { id: 'expiry', label: 'Shortest Expiry', sub: 'Products in stock – soonest expiry first', icon: CalendarClock },
];

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
export const rupees = (n: number | string | null | undefined) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => new Date().toISOString().slice(0, 10);
const dmy = (d?: string | null) => (d ? d.split('-').reverse().join('-') : '');
const crdr = (n: number) => `${money(Math.abs(n))} ${n >= 0 ? 'Cr' : 'Dr'}`;
const STORE_LABEL: Record<string, string> = {
  RAW_MATERIAL_STORE: 'Raw material store', SPARE_PARTS_STORE: 'Spare parts store', FINISHED_GOODS_STORE: 'Finished goods store',
  WIP_LINE: 'Production line', DAMAGED_HOLD: 'Damaged items area', QUARANTINE: 'Waiting for quality check', RECEIVING: 'Receiving area',
};
const MODE_LABEL: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', BANK_TRANSFER: 'Bank transfer', CHEQUE: 'Cheque', CARD: 'Card', CREDIT: 'Credit', MULTIPLE: 'Multiple' };
const PAY_STATUS: Record<string, { l: string; cls: string }> = {
  UNPAID: { l: 'Unpaid', cls: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200' },
  PART_PAID: { l: 'Part paid', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  PAID: { l: 'Paid', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' },
  PAID_AT_PURCHASE: { l: 'Paid at purchase', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' },
};

const ctl = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:border-slate-700 dark:bg-slate-900 dark:focus:ring-indigo-900';
const btnLine = 'inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800';
const btnMain = 'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50';
const btnOut = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
const th = 'py-2 pr-3 font-semibold';
const num = 'py-2 pr-3 text-right tabular-nums';
const theadRow = 'border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400';
const tRow = 'border-b border-slate-100 last:border-0 dark:border-slate-800';

export function Panel({ title, help, right, children }: { title: string; help?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50 sm:px-5">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {title}
          </h2>
          {help && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{help}</p>}
        </div>
        {right}
      </header>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">{children}</p>;
}

function Lbl({ label, required, hint, children, className = '' }: { label: string; required?: boolean; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">{label}{required && <span className="text-red-600 dark:text-red-400"> *</span>}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{hint}</span>}
    </label>
  );
}

function Err({ msg, onClose }: { msg: string | null; onClose?: () => void }) {
  if (!msg) return null;
  return (
    <p role="alert" className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
      <span className="flex-1">{msg}</span>
      {onClose && <button type="button" onClick={onClose} aria-label="Dismiss"><X className="h-4 w-4" /></button>}
    </p>
  );
}

/** Sub-navigation inside the Buying tab – numbered, in workflow order. */
export function BuySubNav({ value, onChange, counts }: { value: BuySection; onChange: (s: BuySection) => void; counts?: Partial<Record<BuySection, string>> }) {
  const move = (event: React.KeyboardEvent<HTMLButtonElement>, direction: -1 | 1) => {
    const current = BUY_SECTIONS.findIndex((section) => section.id === value);
    const next = BUY_SECTIONS[(current + direction + BUY_SECTIONS.length) % BUY_SECTIONS.length];
    event.preventDefault();
    onChange(next.id);
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`nav[aria-label="Buying sections"] button[data-buy-section="${next.id}"]`)?.focus();
    });
  };
  return (
    <nav aria-label="Buying sections" className="print:hidden grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {BUY_SECTIONS.map((s) => {
        const Icon = s.icon;
        const active = s.id === value;
        return (
          <button key={s.id} type="button" data-buy-section={s.id} onClick={() => onChange(s.id)}
            onKeyDown={(event) => {
              // Treat the buying sections as one left-to-right workflow list on every screen size.
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowRight') move(event, 1);
              else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') move(event, -1);
            }}
            aria-current={active ? 'page' : undefined} title={s.sub}
            className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${
              active
                ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500 dark:border-indigo-400 dark:bg-indigo-950/50 dark:ring-indigo-400'
                : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
            }`}>
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${active ? 'bg-indigo-600 text-white dark:bg-indigo-500' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}><Icon className="h-4 w-4" /></span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{s.label}</span>
              <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{counts?.[s.id] ?? s.sub}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

/** Small "next step" line at the bottom of a section. */
export function BuyNext({ from, onGo }: { from: BuySection; onGo: (s: BuySection) => void }) {
  const i = BUY_SECTIONS.findIndex((s) => s.id === from);
  const next = BUY_SECTIONS[i + 1];
  if (!next) return null;
  return (
    <div className="print:hidden flex flex-col items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center">
      <p className="text-sm text-slate-600 dark:text-slate-400">Next: <strong className="text-slate-900 dark:text-slate-100">{next.label}</strong> – {next.sub.toLowerCase()}.</p>
      <button type="button" onClick={() => onGo(next.id)} className={btnMain}>Go to {next.label} <ArrowRight className="h-4 w-4" /></button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1C. Purchase Bill – all supplier bills with payment status
// ---------------------------------------------------------------------------
export function PurchaseBills({ refreshKey, billTiers, onNew, onView, onEdit, onReturn, onPay }: {
  refreshKey: unknown;
  /** bill id → highest cost level of any item on it (best / better / average / high) */
  billTiers?: Record<string, string>;
  onNew: () => void;
  onView: (id: number) => void;
  onEdit: (id: number) => void;
  onReturn: (entryId: number) => void;
  onPay: (vendorId: number, entryId: number) => void;
}) {
  const [bills, setBills] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => { api('/api/purchase-bills').then(setBills).catch((e) => setErr(e.message)); }, [refreshKey]);

  const shown = bills.filter((b) => {
    if (status === 'DUE' && !(b.due > 0)) return false;
    if (status === 'PAID' && b.due > 0) return false;
    if (status === 'TO_RECEIVE' && b.receipt_status !== 'PENDING') return false;
    const s = q.trim().toLowerCase();
    return !s || [b.number, b.vendor_name, b.invoice_no, b.po_number].some((x) => String(x || '').toLowerCase().includes(s));
  });
  const totalNet = shown.reduce((s, b) => s + b.net_payable, 0);
  const totalDue = shown.reduce((s, b) => s + (b.due || 0), 0);

  return (
    <Panel title="Purchase Bill" help="Every supplier bill. Credit bills stay due until you pay them or return goods against them."
      right={<button type="button" onClick={onNew} className={btnMain}><ReceiptText className="h-4 w-4" /> New Purchase Bill</button>}>
      <Err msg={err} />
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Lbl label="Search" className="w-full sm:w-64">
          <span className="relative block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className={`${ctl} pl-8`} placeholder="Bill, supplier, PO…" value={q} onChange={(e) => setQ(e.target.value)} />
          </span>
        </Lbl>
        <Lbl label="Show" className="w-48">
          <KeyboardSelect
            className={ctl}
            ariaLabel="Show"
            placeholder="All bills"
            value={status}
            onChange={setStatus}
            options={[
              { value: '', label: 'All bills' },
              { value: 'DUE', label: 'Payment due' },
              { value: 'PAID', label: 'Fully paid' },
              { value: 'TO_RECEIVE', label: 'Goods to receive' },
            ]}
          />
        </Lbl>
      </div>
      {shown.length === 0 ? (
        <Empty>{bills.length === 0 ? <>No purchase bills yet. Press <strong>New Purchase Bill</strong> to enter the supplier’s bill.</> : 'No bill matches.'}</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-sm">
            <thead><tr className={theadRow}>
              <th className={`${th} pl-4`}>Bill</th><th className={th}>Supplier</th><th className={th}>Goods</th><th className={th} title="The highest cost level of any item on this bill, compared with the lowest rate ever paid">Cost</th><th className={th}>Payment</th>
              <th className={`${th} text-right`}>Net payable</th><th className={`${th} text-right`}>Returned</th><th className={`${th} text-right`}>Due</th><th className="py-2" />
            </tr></thead>
            <tbody>
              {shown.map((b) => {
                const ps = PAY_STATUS[b.pay_status] ?? PAY_STATUS.PAID;
                const tier = billTiers?.[b.id];
                return (
                  <tr key={b.id} className={`border-b-2 transition-colors ${tier ? `border-white dark:border-slate-900 ${tierOf(tier).row}` : 'border-slate-100 last:border-0 dark:border-slate-800'}`}>
                    <td className={`py-2 pl-3 pr-3 ${tier ? tierOf(tier).accent : 'border-l-4 border-l-transparent'}`}><div className="font-semibold">{b.number}</div><div className="text-xs text-slate-500 dark:text-slate-400">{dmy(b.date)}{b.po_number ? ` · ${b.po_number}` : ''}</div></td>
                    <td className="py-2 pr-3"><div>{b.vendor_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">Bill {b.invoice_no} · {dmy(b.invoice_date)}</div></td>
                    <td className="py-2 pr-3">{b.receipt_status === 'PENDING'
                      ? <span className="rounded border border-dashed border-indigo-400 px-1.5 py-0.5 text-xs font-medium text-indigo-800 dark:border-indigo-500 dark:text-indigo-200">To receive</span>
                      : <span className="rounded border border-slate-300 px-1.5 py-0.5 text-xs font-medium text-slate-700 dark:border-slate-600 dark:text-slate-300">Received</span>}</td>
                    <td className="py-2 pr-3">{tier ? <CostChip tier={tier} /> : <span className="text-xs text-slate-400">–</span>}</td>
                    <td className="py-2 pr-3"><span className={`rounded px-1.5 py-0.5 text-xs font-medium ${ps.cls}`}>{ps.l}</span><div className="text-xs text-slate-500 dark:text-slate-400">{MODE_LABEL[b.payment_mode] ?? b.payment_mode}</div></td>
                    <td className={`${num} font-semibold`}>{rupees(b.net_payable)}</td>
                    <td className={num}>{b.returned ? rupees(b.returned) : '–'}</td>
                    <td className={`${num} font-semibold ${b.due > 0 ? 'text-red-700 dark:text-red-300' : ''}`}>{b.due > 0 ? rupees(b.due) : '–'}</td>
                    <td className="py-2 text-right">
                      <span className="inline-flex flex-wrap justify-end gap-1.5">
                        <button type="button" onClick={() => onView(b.id)} className={btnLine}><FileText className="h-3.5 w-3.5" /> View</button>
                        {b.receipt_status === 'PENDING' && !b.returned && <button type="button" onClick={() => onEdit(b.id)} className={btnLine}><Pencil className="h-3.5 w-3.5" /> Edit</button>}
                        {b.receipt_status !== 'PENDING' && <button type="button" onClick={() => onReturn(b.id)} className={btnLine} title="Return goods from this bill"><Undo2 className="h-3.5 w-3.5" /> Return</button>}
                        {b.due > 0 && <button type="button" onClick={() => onPay(b.vendor_id, b.id)} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-700"><IndianRupee className="h-3.5 w-3.5" /> Pay</button>}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="border-t-2 border-slate-200 font-semibold dark:border-slate-700">
              <td className="py-2 pl-4 pr-3" colSpan={5}>{shown.length} bill{shown.length === 1 ? '' : 's'}</td>
              <td className={num}>{rupees(totalNet)}</td><td /><td className={`${num} text-red-700 dark:text-red-300`}>{rupees(totalDue)}</td><td />
            </tr></tfoot>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// 1D. Credit Note – goods sent back against a received bill
// ---------------------------------------------------------------------------
export function PurchaseReturns({ refreshKey, presetEntryId, onSaved, onView }: {
  refreshKey: unknown;
  presetEntryId: number | null;
  onSaved: (r: any) => void;
  onView: (id: number) => void;
}) {
  const [bills, setBills] = useState<any[]>([]);
  const [returns, setReturns] = useState<any[]>([]);
  const [entryId, setEntryId] = useState<string>(presetEntryId ? String(presetEntryId) : '');
  const [bill, setBill] = useState<any>(null);
  const [rows, setRows] = useState<Record<number, { qty: string; store: string }>>({});
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api('/api/purchase-bills').then(setBills).catch(() => {});
    api('/api/purchase-returns').then(setReturns).catch(() => {});
  }, [refreshKey]);
  useEffect(() => { if (presetEntryId) setEntryId(String(presetEntryId)); }, [presetEntryId]);

  const loadBill = (id: string) => {
    setBill(null); setRows({}); setErr(null);
    if (!id) return;
    api(`/api/purchase-entries/${id}/returnable`).then((b) => {
      setBill(b);
      const r: Record<number, { qty: string; store: string }> = {};
      for (const l of b.lines) r[l.id] = { qty: '', store: l.stores[0]?.store ?? '' };
      setRows(r);
    }).catch((e) => setErr(e.message));
  };
  useEffect(() => { loadBill(entryId); }, [entryId, refreshKey]);

  const eligible = bills.filter((b) => b.receipt_status !== 'PENDING');
  const calc = useMemo(() => {
    if (!bill) return { lines: [] as any[], taxable: 0, tax: 0, total: 0 };
    const lines = bill.lines.map((l: any) => {
      const q = Number(rows[l.id]?.qty || 0);
      const f = l.qty ? q / l.qty : 0;
      const taxable = l.taxable * f;
      const tax = (l.cgst + l.sgst + l.igst) * f;
      return { l, q, taxable, tax };
    });
    const taxable = lines.reduce((s: number, x: any) => s + x.taxable, 0);
    const tax = lines.reduce((s: number, x: any) => s + x.tax, 0);
    return { lines, taxable, tax, total: taxable + tax };
  }, [bill, rows]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!bill) { setErr('Choose the purchase bill.'); return; }
    const lines = calc.lines.filter((x: any) => x.q > 0);
    if (!lines.length) { setErr('Enter the quantity to return for at least one item.'); return; }
    for (const x of lines) {
      if (x.q > x.l.returnable_qty) { setErr(`${x.l.product_name}: you can return at most ${x.l.returnable_qty}.`); return; }
      if (!rows[x.l.id]?.store) { setErr(`${x.l.product_name}: none of it is in stock, so it cannot be returned.`); return; }
    }
    setSaving(true);
    try {
      const r = await api('/api/purchase-returns', {
        method: 'POST',
        body: JSON.stringify({ entry_id: bill.id, date, reason, lines: lines.map((x: any) => ({ entry_line_id: x.l.id, qty: x.q, store: rows[x.l.id].store })) }),
      });
      setReason(''); setEntryId(''); setBill(null);
      onSaved(r);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <Panel title="Credit Note" help="Choose the bill, enter what goes back. Stock goes out, the GST credit is reversed and the supplier’s balance comes down (credit note).">
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-[2fr_1fr_2fr]">
            <Lbl label="Purchase bill" required hint={bills.some((b) => b.receipt_status === 'PENDING') ? 'Bills whose goods are not received yet are not listed – receive them first.' : undefined}>
              <KeyboardSelect
                className={ctl}
                ariaLabel="Purchase bill"
                placeholder="Choose a bill…"
                emptyText="No received bill yet"
                value={entryId}
                onChange={setEntryId}
                options={eligible.map((b) => ({
                  value: String(b.id),
                  label: `${b.number} – ${b.vendor_name} (bill ${b.invoice_no}, ${rupees(b.net_payable)})`,
                }))}
              />
            </Lbl>
            <Lbl label="Return date" required>
              <input type="date" className={ctl} value={date} max={today()} min={bill?.date} onChange={(e) => setDate(e.target.value)} required />
            </Lbl>
            <Lbl label="Reason" required>
              <input className={ctl} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Damaged on arrival, wrong size, excess supply" maxLength={200} required />
            </Lbl>
          </div>

          {bill && (
            <>
              <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-800 dark:bg-slate-800/40">
                <strong>{bill.vendor_name}</strong>{bill.vendor_gstin ? ` · GSTIN ${bill.vendor_gstin}` : ''} · Bill {bill.invoice_no} dated {dmy(bill.invoice_date)} · {bill.invoice_type === 'INTER_STATE' ? 'IGST' : 'CGST + SGST'}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-sm">
                  <thead><tr className={theadRow}>
                    <th className={th}>Item</th><th className={`${th} text-right`}>Bought</th><th className={`${th} text-right`}>Returned</th><th className={`${th} text-right`}>Can return</th>
                    <th className={`${th} text-right`}>Rate</th><th className={`${th} w-28`}>Return qty</th><th className={`${th} w-52`}>Take from</th><th className={`${th} text-right`}>Value + GST</th>
                  </tr></thead>
                  <tbody>
                    {calc.lines.map(({ l, q, taxable, tax }: any) => (
                      <tr key={l.id} className={tRow}>
                        <td className="py-2 pr-3"><div className="font-medium">{l.product_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{l.sku} · GST {l.gst_rate}%</div></td>
                        <td className={num}>{l.qty} {l.unit}</td>
                        <td className={num}>{l.returned_qty || '–'}</td>
                        <td className={`${num} font-semibold`}>{l.returnable_qty}</td>
                        <td className={num}>{rupees(l.net_rate)}</td>
                        <td className="py-2 pr-3">
                          <input type="number" min={0} max={l.returnable_qty} step="any" disabled={l.returnable_qty <= 0 || !l.stores.length}
                            className={`${ctl} text-right ${q > l.returnable_qty ? 'border-red-500' : ''}`} value={rows[l.id]?.qty ?? ''}
                            onChange={(e) => setRows({ ...rows, [l.id]: { ...rows[l.id], qty: e.target.value } })} placeholder="0" />
                        </td>
                        <td className="py-2 pr-3">
                          {l.stores.length ? (
                            <KeyboardSelect
                              className={ctl}
                              ariaLabel={`Take from (${l.product_name})`}
                              placeholder="Choose store…"
                              value={rows[l.id]?.store ?? ''}
                              onChange={(v) => setRows({ ...rows, [l.id]: { ...rows[l.id], store: v } })}
                              options={l.stores.map((s: any) => ({ value: s.store, label: `${STORE_LABEL[s.store] ?? s.store} (${s.qty})` }))}
                            />
                          ) : <span className="text-xs text-slate-500 dark:text-slate-400">Not in stock</span>}
                        </td>
                        <td className={num}>{q > 0 ? rupees(taxable + tax) : '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-col items-end gap-1 text-sm">
                <div className="flex w-full max-w-xs justify-between"><span className="text-slate-500 dark:text-slate-400">Taxable value</span><span className="tabular-nums">{rupees(calc.taxable)}</span></div>
                <div className="flex w-full max-w-xs justify-between"><span className="text-slate-500 dark:text-slate-400">GST reversed</span><span className="tabular-nums">{rupees(calc.tax)}</span></div>
                <div className="flex w-full max-w-xs justify-between border-t border-slate-200 pt-1 text-base font-semibold dark:border-slate-700"><span>Credit note value</span><span className="tabular-nums">{rupees(calc.total)}</span></div>
              </div>
            </>
          )}
          <Err msg={err} onClose={() => setErr(null)} />
          <div className="flex justify-end">
            <button type="submit" disabled={saving || !bill || calc.total <= 0} className={btnMain}><Undo2 className="h-4 w-4" /> {saving ? 'Saving…' : 'Save Credit Note'}</button>
          </div>
        </form>
      </Panel>

      <Panel title="Credit notes" help="Goods sent back to suppliers.">
        {returns.length === 0 ? <Empty>No credit notes yet.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-sm">
              <thead><tr className={theadRow}><th className={th}>Credit note</th><th className={th}>Supplier</th><th className={th}>Against bill</th><th className={th}>Reason</th><th className={`${th} text-right`}>Value</th><th /></tr></thead>
              <tbody>
                {returns.map((r) => (
                  <tr key={r.id} className={tRow}>
                    <td className="py-2 pr-3"><div className="font-semibold">{r.number}</div><div className="text-xs text-slate-500 dark:text-slate-400">{dmy(r.date)} · {r.items} item{r.items === 1 ? '' : 's'}</div></td>
                    <td className="py-2 pr-3">{r.vendor_name}</td>
                    <td className="py-2 pr-3">{r.entry_number}<div className="text-xs text-slate-500 dark:text-slate-400">Bill {r.invoice_no}</div></td>
                    <td className="py-2 pr-3">{r.reason}</td>
                    <td className={`${num} font-semibold`}>{rupees(r.total)}</td>
                    <td className="py-2 text-right"><button type="button" onClick={() => onView(r.id)} className={btnLine}><FileText className="h-3.5 w-3.5" /> View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1E. Supplier Ledger – summary of all suppliers, one supplier's statement, record payment
// ---------------------------------------------------------------------------
export function SupplierLedger({ vendors, refreshKey, presetVendorId, presetEntryId, onPaid }: {
  vendors: any[];
  refreshKey: unknown;
  presetVendorId: number | null;
  presetEntryId: number | null;
  onPaid: (p: any) => void;
}) {
  const [summary, setSummary] = useState<any[]>([]);
  const [vendorId, setVendorId] = useState<string>(presetVendorId ? String(presetVendorId) : '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [led, setLed] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showPay, setShowPay] = useState(!!presetEntryId);
  const [pay, setPay] = useState({ date: today(), amount: '', mode: 'BANK_TRANSFER', reference: '', entry_id: presetEntryId ? String(presetEntryId) : '', notes: '' });
  const [payErr, setPayErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { api('/api/suppliers/summary').then(setSummary).catch((e) => setErr(e.message)); }, [refreshKey]);
  useEffect(() => {
    if (presetVendorId) setVendorId(String(presetVendorId));
    if (presetEntryId) { setShowPay(true); setPay((p) => ({ ...p, entry_id: String(presetEntryId), amount: '' })); }
  }, [presetVendorId, presetEntryId]);
  useEffect(() => {
    setLed(null); setErr(null);
    if (!vendorId) return;
    const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
    api(`/api/suppliers/${vendorId}/ledger${qs ? `?${qs}` : ''}`).then(setLed).catch((e) => setErr(e.message));
  }, [vendorId, from, to, refreshKey]);

  // Pre-fill the amount with what is due on the chosen bill
  useEffect(() => {
    if (!led || !pay.entry_id || pay.amount) return;
    const b = led.bills.find((x: any) => String(x.id) === pay.entry_id);
    if (b) setPay((p) => ({ ...p, amount: String(b.due) }));
  }, [led, pay.entry_id]);

  const withActivity = summary.filter((s) => s.purchases || s.paid || s.returns);
  const totalOwed = withActivity.reduce((s, x) => s + x.balance, 0);
  const openBills = led ? led.bills.filter((b: any) => b.due > 0) : [];

  const savePay = async (e: React.FormEvent) => {
    e.preventDefault();
    setPayErr(null);
    setSaving(true);
    try {
      const p = await api('/api/supplier-payments', {
        method: 'POST',
        body: JSON.stringify({
          vendor_id: Number(vendorId), date: pay.date, amount: Number(pay.amount), mode: pay.mode,
          reference: pay.reference || undefined, entry_id: pay.entry_id ? Number(pay.entry_id) : null, notes: pay.notes || undefined,
        }),
      });
      setPay({ date: today(), amount: '', mode: 'BANK_TRANSFER', reference: '', entry_id: '', notes: '' });
      setShowPay(false);
      onPaid(p);
    } catch (e: any) {
      setPayErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <Panel title="Supplier Ledger" help="Choose a supplier to see the full statement – bills (Cr), returns and payments (Dr) with the running balance.">
        <div className="print:hidden grid gap-3 md:grid-cols-[2fr_1fr_1fr_auto] md:items-end">
          <Lbl label="Supplier" required>
            <KeyboardSelect
              className={ctl}
              ariaLabel="Supplier"
              placeholder="Choose a supplier…"
              value={vendorId}
              onChange={(v) => { setVendorId(v); setShowPay(false); setPay((p) => ({ ...p, entry_id: '', amount: '' })); }}
              options={vendors.map((v) => ({ value: String(v.id), label: `${v.name} (${v.code})` }))}
            />
          </Lbl>
          <Lbl label="From"><input type="date" className={ctl} value={from} max={fromMaxDate(to)} onChange={(e) => onRangeDateChange(e, setFrom)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              const row = e.currentTarget.closest('.grid');
              const inputs = row ? [...row.querySelectorAll<HTMLInputElement>('input[type="date"]')] : [];
              inputs[1]?.focus();
            }} /></Lbl>
          <Lbl label="To"><input type="date" className={ctl} value={to} min={from || undefined} max={maxFilterDate()} onChange={(e) => onRangeDateChange(e, setTo)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              const card = e.currentTarget.closest('section');
              const recBtn = card?.querySelector<HTMLButtonElement>('[data-record-payment]');
              recBtn?.focus();
            }} /></Lbl>
          <div className="flex gap-2">
            {(from || to) && <button type="button" className={btnOut} onClick={() => { setFrom(''); setTo(''); }}>All dates</button>}
          </div>
        </div>
        <div className="mt-3"><Err msg={err} /></div>

        {!vendorId && (
          withActivity.length === 0 ? <Empty>No supplier has a bill or payment yet.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead><tr className={theadRow}>
                  <th className={th}>Supplier</th><th className={`${th} text-right`}>Purchases</th><th className={`${th} text-right`}>Returns</th>
                  <th className={`${th} text-right`}>Paid</th><th className={`${th} text-right`}>Balance</th><th className={`${th} text-right`}>Open bills</th><th />
                </tr></thead>
                <tbody>
                  {withActivity.map((s) => (
                    <tr key={s.id} className={tRow}>
                      <td className="py-2 pr-3"><div className="font-semibold">{s.name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{s.code}{s.last_date ? ` · last ${dmy(s.last_date)}` : ''}</div></td>
                      <td className={num}>{rupees(s.purchases)}</td><td className={num}>{rupees(s.returns)}</td><td className={num}>{rupees(s.paid)}</td>
                      <td className={`${num} font-semibold ${s.balance > 0 ? 'text-red-700 dark:text-red-300' : ''}`}>{crdr(s.balance)}</td>
                      <td className={num}>{s.open_bills || '–'}</td>
                      <td className="py-2 text-right"><button type="button" onClick={() => setVendorId(String(s.id))} className={btnLine}><BookOpen className="h-3.5 w-3.5" /> Ledger</button></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr className="border-t-2 border-slate-200 font-semibold dark:border-slate-700">
                  <td className="py-2 pr-3" colSpan={4}>Total we owe suppliers</td><td className={num}>{crdr(totalOwed)}</td><td colSpan={2} />
                </tr></tfoot>
              </table>
            </div>
          )
        )}

        {led && (
          <div className="space-y-4">
            <div className="print:hidden flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                <button type="button" data-record-payment className={btnMain} onClick={() => setShowPay(!showPay)}><IndianRupee className="h-4 w-4" /> Record Payment</button>
                <button type="button" className={btnOut} onClick={() => setVendorId('')}>All suppliers</button>
              </div>
              <div className="flex gap-2">
                <a className={btnOut} download href={`/api/suppliers/${vendorId}/ledger.csv?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}`}><Download className="h-4 w-4" /> Download Excel</a>
                <button type="button" className={btnOut} onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / PDF</button>
              </div>
            </div>

            {showPay && (
              <form
                onSubmit={savePay}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
                  const target = e.target as HTMLElement;
                  if (target.tagName !== 'INPUT') return;
                  e.preventDefault();
                  const fields = [...e.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button[role="combobox"]:not(:disabled), button[type="submit"]:not(:disabled)')];
                  const idx = fields.indexOf(target);
                  const next = idx >= 0 ? fields[idx + 1] : null;
                  if (!next) return;
                  next.focus();
                  if (next instanceof HTMLInputElement) {
                    try { next.select(); } catch { /* ignore */ }
                  }
                }}
                className="print:hidden space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-900 dark:bg-emerald-950/30"
              >
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Payment to {led.vendor.name}</div>
                <div className="grid gap-3 md:grid-cols-3">
                  <Lbl label="Against bill" hint="“On account” is used for the oldest unpaid bills first.">
                    <KeyboardSelect
                      className={ctl}
                      ariaLabel="Against bill"
                      placeholder="On account (no particular bill)"
                      value={pay.entry_id}
                      onChange={(v) => {
                        const b = led.bills.find((x: any) => String(x.id) === v);
                        setPay({ ...pay, entry_id: v, amount: b ? String(b.due) : pay.amount });
                      }}
                      options={[
                        { value: '', label: 'On account (no particular bill)' },
                        ...openBills.map((b: any) => ({ value: String(b.id), label: `${b.number} · bill ${b.invoice_no} – due ${rupees(b.due)}` })),
                      ]}
                    />
                  </Lbl>
                  <Lbl label="Amount (₹)" required>
                    <input type="number" min={0.01} step="0.01" className={`${ctl} text-right`} value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} required />
                  </Lbl>
                  <Lbl label="Payment date" required>
                    <input type="date" className={ctl} value={pay.date} max={today()} onChange={(e) => setPay({ ...pay, date: e.target.value })} required />
                  </Lbl>
                  <Lbl label="Paid by" required>
                    <KeyboardSelect
                      className={ctl}
                      ariaLabel="Paid by"
                      placeholder="Select payment mode…"
                      value={pay.mode}
                      onChange={(v) => setPay({ ...pay, mode: v })}
                      options={['BANK_TRANSFER', 'UPI', 'CHEQUE', 'CASH', 'CARD'].map((m) => ({ value: m, label: MODE_LABEL[m] }))}
                    />
                  </Lbl>
                  <Lbl label={pay.mode === 'CHEQUE' ? 'Cheque no.' : 'Reference (UTR / transaction id)'} required={pay.mode !== 'CASH'}>
                    <input className={ctl} value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} maxLength={60} required={pay.mode !== 'CASH'} />
                  </Lbl>
                  <Lbl label="Note">
                    <input className={ctl} value={pay.notes} onChange={(e) => setPay({ ...pay, notes: e.target.value })} maxLength={300} />
                  </Lbl>
                </div>
                <Err msg={payErr} onClose={() => setPayErr(null)} />
                <div className="flex justify-end gap-2">
                  <button type="button" className={btnOut} onClick={() => setShowPay(false)}>Cancel</button>
                  <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"><IndianRupee className="h-4 w-4" /> {saving ? 'Saving…' : 'Save Payment'}</button>
                </div>
              </form>
            )}

            {/* Statement */}
            <article className="print-ledger overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
              <header className="flex flex-wrap items-end justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Supplier Ledger</div>
                  <div className="text-lg font-semibold text-slate-900 dark:text-slate-100">{led.vendor.name} <span className="text-sm font-normal text-slate-500">({led.vendor.code})</span></div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">{led.vendor.gstin ? `GSTIN ${led.vendor.gstin}` : 'Unregistered'}{led.vendor.payment_terms ? ` · Terms: ${led.vendor.payment_terms}` : ''}</div>
                </div>
                <div className="text-right text-sm">
                  <div className="text-slate-500 dark:text-slate-400">{led.from ? dmy(led.from) : 'Start'} to {led.to ? dmy(led.to) : 'today'}</div>
                  <div className="text-base font-semibold">Closing: <span className={led.closing > 0 ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'}>{crdr(led.closing)}</span></div>
                </div>
              </header>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-sm">
                  <thead><tr className={`${theadRow} bg-white dark:bg-slate-900`}>
                    <th className={`${th} pl-4`}>Date</th><th className={th}>Voucher</th><th className={th}>Particulars</th>
                    <th className={`${th} text-right`}>Debit</th><th className={`${th} text-right`}>Credit</th><th className={`${th} pr-4 text-right`}>Balance</th>
                  </tr></thead>
                  <tbody>
                    <tr className={`${tRow} bg-slate-50/60 dark:bg-slate-800/30`}>
                      <td className="py-2 pl-4 pr-3" /><td /><td className="py-2 pr-3 font-medium">Opening balance</td><td /><td />
                      <td className={`${num} pr-4 font-medium`}>{crdr(led.opening)}</td>
                    </tr>
                    {led.rows.length === 0 && <tr><td colSpan={6} className="py-4 text-center text-slate-500 dark:text-slate-400">No entries in this period.</td></tr>}
                    {led.rows.map((r: any, i: number) => (
                      <tr key={i} className={tRow}>
                        <td className="py-2 pl-4 pr-3 whitespace-nowrap">{dmy(r.date)}</td>
                        <td className="py-2 pr-3 whitespace-nowrap font-medium">{r.number}</td>
                        <td className="py-2 pr-3">{r.particulars}</td>
                        <td className={num}>{r.debit ? money(r.debit) : ''}</td>
                        <td className={num}>{r.credit ? money(r.credit) : ''}</td>
                        <td className={`${num} pr-4`}>{crdr(r.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 font-semibold dark:border-slate-700">
                      <td className="py-2 pl-4" colSpan={3}>Total</td><td className={num}>{money(led.total_debit)}</td><td className={num}>{money(led.total_credit)}</td><td />
                    </tr>
                    <tr className="font-semibold">
                      <td className="py-2 pl-4" colSpan={5}>Closing balance {led.closing > 0 ? '(we owe the supplier)' : led.closing < 0 ? '(supplier owes us / advance)' : ''}</td>
                      <td className={`${num} pr-4`}>{crdr(led.closing)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </article>

            {/* Bill-wise dues */}
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Bill-wise outstanding (credit bills)</h3>
              {led.bills.length === 0 ? <Empty>No credit bills for this supplier.</Empty> : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[700px] text-sm">
                    <thead><tr className={theadRow}>
                      <th className={th}>Bill</th><th className={`${th} text-right`}>Net payable</th><th className={`${th} text-right`}>Returned</th>
                      <th className={`${th} text-right`}>Paid against bill</th><th className={`${th} text-right`}>On account used</th><th className={`${th} text-right`}>Due</th><th className={th}>Status</th>
                    </tr></thead>
                    <tbody>
                      {led.bills.map((b: any) => {
                        const ps = PAY_STATUS[b.status] ?? PAY_STATUS.PAID;
                        return (
                          <tr key={b.id} className={tRow}>
                            <td className="py-2 pr-3"><span className="font-semibold">{b.number}</span><div className="text-xs text-slate-500 dark:text-slate-400">{dmy(b.date)} · bill {b.invoice_no}</div></td>
                            <td className={num}>{rupees(b.net_payable)}</td><td className={num}>{b.returned ? rupees(b.returned) : '–'}</td>
                            <td className={num}>{b.paid ? rupees(b.paid) : '–'}</td><td className={num}>{b.adjusted ? rupees(b.adjusted) : '–'}</td>
                            <td className={`${num} font-semibold`}>{b.due > 0 ? rupees(b.due) : '–'}</td>
                            <td className="py-2 pr-3"><span className={`rounded px-1.5 py-0.5 text-xs font-medium ${ps.cls}`}>{ps.l}</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Printable documents: credit note, purchase order
// ---------------------------------------------------------------------------
export function DocModal({ title, onClose, children, actions }: { title: string; onClose: () => void; children: React.ReactNode; actions?: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="print-area fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 print:static print:bg-white print:p-0" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="my-6 w-full max-w-4xl rounded-xl bg-white text-slate-900 shadow-xl print:my-0 print:shadow-none">
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <span className="text-sm text-slate-500">{title}</span>
          <div className="flex gap-2">
            {actions}
            <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"><Printer className="h-4 w-4" /> Print / Save as PDF</button>
            <button onClick={onClose} className="rounded p-1 hover:bg-slate-100" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

const dth = 'border border-slate-300 px-1.5 py-1 text-left text-xs font-semibold';
const dtd = 'border border-slate-300 px-1.5 py-1 text-sm';

export function DebitNoteView({ id, onClose }: { id: number; onClose: () => void }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/purchase-returns/${id}`).then(setR).catch((e) => setErr(e.message)); }, [id]);
  return (
    <DocModal title="Credit note (goods returned)" onClose={onClose}>
      {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
      {r && (
        <div className="space-y-4 p-6">
          <div className="text-center"><div className="text-lg font-bold tracking-wide">CREDIT NOTE</div><div className="text-xs text-slate-500">Goods returned to supplier</div></div>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div className="rounded border border-slate-300 p-3">
              <div className="text-xs font-semibold uppercase text-slate-500">Supplier</div>
              <div className="font-semibold">{r.vendor_name} <span className="font-normal text-slate-500">({r.vendor_code})</span></div>
              {r.vendor_address && <div>{r.vendor_address}</div>}
              <div>GSTIN: {r.vendor_gstin || 'Unregistered'} · State code {r.vendor_state_code}</div>
            </div>
            <div className="rounded border border-slate-300 p-3">
              <div className="grid grid-cols-[120px_1fr] gap-y-0.5">
                <span className="text-slate-500">Credit note no.</span><strong>{r.number}</strong>
                <span className="text-slate-500">Date</span><span>{dmy(r.date)}</span>
                <span className="text-slate-500">Against bill</span><span>{r.invoice_no} · {dmy(r.invoice_date)}</span>
                <span className="text-slate-500">Our entry</span><span>{r.entry_number}</span>
                <span className="text-slate-500">Reason</span><span>{r.reason}</span>
              </div>
            </div>
          </div>
          <table className="w-full border-collapse">
            <thead className="bg-slate-100"><tr>
              <th className={dth}>#</th><th className={dth}>Item</th><th className={dth}>HSN</th><th className={`${dth} text-right`}>Qty</th><th className={dth}>Unit</th>
              <th className={`${dth} text-right`}>Rate</th><th className={`${dth} text-right`}>Taxable</th><th className={`${dth} text-right`}>GST %</th><th className={`${dth} text-right`}>GST</th><th className={`${dth} text-right`}>Total</th>
            </tr></thead>
            <tbody>
              {r.lines.map((l: any, i: number) => (
                <tr key={l.id}>
                  <td className={dtd}>{i + 1}</td><td className={dtd}><div className="font-medium">{l.product_name}</div><div className="text-xs text-slate-500">{l.sku} · from {STORE_LABEL[l.store] ?? l.store}</div></td>
                  <td className={dtd}>{l.hsn_code}</td><td className={`${dtd} text-right`}>{l.qty}</td><td className={dtd}>{l.unit}</td>
                  <td className={`${dtd} text-right`}>{money(l.rate)}</td><td className={`${dtd} text-right`}>{money(l.taxable)}</td><td className={`${dtd} text-right`}>{l.gst_rate}</td>
                  <td className={`${dtd} text-right`}>{money(l.cgst + l.sgst + l.igst)}</td><td className={`${dtd} text-right`}>{money(l.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="ml-auto w-full max-w-xs">
            <table className="w-full border-collapse text-sm"><tbody>
              {[['Taxable value', r.taxable_amount], ['CGST', r.cgst], ['SGST', r.sgst], ['IGST', r.igst]].filter(([k, v]) => v !== 0 || k === 'Taxable value').map(([k, v]) => (
                <tr key={k as string}><td className={dtd}>{k}</td><td className={`${dtd} text-right`}>{money(v as number)}</td></tr>
              ))}
              <tr className="bg-slate-100"><td className={`${dtd} font-bold`}>Credit note value</td><td className={`${dtd} text-right text-base font-bold`}>₹{money(r.total)}</td></tr>
            </tbody></table>
          </div>
          <div className="flex justify-between pt-8 text-xs text-slate-500"><span>Supplier acknowledgement</span><span>Authorised signatory</span></div>
        </div>
      )}
    </DocModal>
  );
}

export function PurchaseOrderView({ id, onClose }: { id: number; onClose: () => void }) {
  const [po, setPo] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/purchase-orders/${id}`).then(setPo).catch((e) => setErr(e.message)); }, [id]);
  return (
    <DocModal title="Purchase order" onClose={onClose}>
      {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
      {po && (
        <div className="space-y-4 p-6">
          <div className="text-center text-lg font-bold tracking-wide">PURCHASE ORDER</div>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div className="rounded border border-slate-300 p-3">
              <div className="text-xs font-semibold uppercase text-slate-500">To (supplier)</div>
              <div className="font-semibold">{po.vendor_name}</div>
              <div>GSTIN: {po.vendor_gstin || 'Unregistered'}</div>
            </div>
            <div className="rounded border border-slate-300 p-3">
              <div className="grid grid-cols-[110px_1fr] gap-y-0.5">
                <span className="text-slate-500">PO no.</span><strong>{po.number}</strong>
                <span className="text-slate-500">PO date</span><span>{dmy(po.date)}</span>
                {po.expected_date && <><span className="text-slate-500">Deliver by</span><span>{dmy(po.expected_date)}</span></>}
                <span className="text-slate-500">Quotation</span><span>{po.quotation_number}</span>
                <span className="text-slate-500">Status</span><span>{String(po.status).replace(/_/g, ' ').toLowerCase()}</span>
              </div>
            </div>
          </div>
          <table className="w-full border-collapse">
            <thead className="bg-slate-100"><tr>
              <th className={dth}>#</th><th className={dth}>Item</th><th className={`${dth} text-right`}>Qty</th><th className={dth}>Unit</th>
              <th className={`${dth} text-right`}>Rate</th><th className={`${dth} text-right`}>GST %</th><th className={`${dth} text-right`}>Amount</th>
            </tr></thead>
            <tbody>
              {po.lines.map((l: any, i: number) => (
                <tr key={l.id}>
                  <td className={dtd}>{i + 1}</td><td className={dtd}><div className="font-medium">{l.product_name}</div><div className="text-xs text-slate-500">{l.sku}</div></td>
                  <td className={`${dtd} text-right`}>{l.qty ?? l.ordered_qty}</td><td className={dtd}>{l.unit}</td>
                  <td className={`${dtd} text-right`}>{money(l.unit_rate)}</td><td className={`${dtd} text-right`}>{l.gst_rate ?? ''}</td>
                  <td className={`${dtd} text-right`}>{money(l.line_total ?? (l.qty ?? l.ordered_qty) * l.unit_rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="ml-auto w-full max-w-xs">
            <table className="w-full border-collapse text-sm"><tbody>
              <tr className="bg-slate-100"><td className={`${dtd} font-bold`}>Total (incl. GST)</td><td className={`${dtd} text-right text-base font-bold`}>₹{money(po.total_amount)}</td></tr>
            </tbody></table>
          </div>
          {po.notes && <p className="text-sm text-slate-600">Note: {po.notes}</p>}
          <div className="flex justify-between pt-8 text-xs text-slate-500"><span>Supplier acceptance</span><span>Authorised signatory</span></div>
        </div>
      )}
    </DocModal>
  );
}
