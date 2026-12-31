import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight, Calculator, Download, FileText, ListChecks, Plus, Printer, ReceiptText, RotateCcw, Search, ShoppingCart, Trash2, X, XCircle,
} from 'lucide-react';
import { api } from './api';
import { Panel } from './PurchaseBook';
import { BillTypeChip, SalesPage, inWords, type SalePreset } from './Sales';
import { fullAddress, stateName } from './states';
import { calcPurchase, r2 } from '../shared/purchaseCalc';
import { fromMaxDate, maxFilterDate, onRangeDateChange } from './DateField';
import { KeyboardSelect } from './KeyboardSelect';
import { topModal } from './arrowNav';
import { backButton, hasEscLayer } from './escBack';

/**
 * Sales module – workflow:
 *   Sales Entry → Sales List → Estimation → Debit Note (goods back from customer) → Return List
 * Two bill types everywhere: With GST (tax invoice SI/…, return = credit note CN/…)
 *                            Without GST (sales bill SB/…, return SR/…)
 */
export type SalesSection = 'entry' | 'list' | 'estimate' | 'return' | 'returns';
export const SALES_SECTIONS: { id: SalesSection; label: string; sub: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'entry', label: 'Sales Entry', sub: 'New sale – with GST or without GST', icon: ShoppingCart },
  { id: 'list', label: 'Sales List', sub: 'Every sale added', icon: ListChecks },
  { id: 'estimate', label: 'Estimation', sub: 'Price offer with profit / loss', icon: Calculator },
  { id: 'return', label: 'Debit Note', sub: 'Goods back – reason mandatory', icon: RotateCcw },
  { id: 'returns', label: 'Return List', sub: 'Every debit note – with / without GST', icon: FileText },
];

const COMPANY_STATE_CODE = '27';
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupees = (n: number) => `₹${money(n)}`;
const num = (s: string) => (s.trim() === '' ? 0 : Number(s));
const dmy = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('-') : '');
const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const monthStart = () => `${todayLocal().slice(0, 7)}-01`;
const MODE: Record<string, string> = { CASH: 'Cash', CREDIT: 'Credit', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', ADJUST: 'Adjusted in account' };

const ctl = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:border-slate-700 dark:bg-slate-950 dark:focus:ring-indigo-900';
const btnLine = 'inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800';
const btnMain = 'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50';
const theadRow = 'border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400';
const th = 'py-2 pr-3 font-semibold';
const numc = 'py-2 pr-3 text-right tabular-nums';
// Row look by bill type (whole row + left bar)
const typeRow = (gst: boolean) => (gst
  ? 'bg-indigo-50/60 hover:bg-indigo-50 dark:bg-indigo-950/25 dark:hover:bg-indigo-950/40'
  : 'bg-slate-50 hover:bg-slate-100/70 dark:bg-slate-800/40 dark:hover:bg-slate-800/60');
const typeBar = (gst: boolean) => (gst ? 'border-l-4 border-l-indigo-500' : 'border-l-4 border-l-slate-400');
// Profit = blue, Loss = amber (no red / green)
const plCls = (v: number) => (v < 0 ? 'text-amber-800 dark:text-amber-300' : 'text-blue-700 dark:text-blue-300');

function Err({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{msg}</p>;
}
function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">{children}</p>;
}
function Filters({ q, setQ, from, setFrom, to, setTo, type, setType, placeholder }: {
  q: string; setQ: (v: string) => void; from: string; setFrom: (v: string) => void; to: string; setTo: (v: string) => void; type: string; setType: (v: string) => void; placeholder: string;
}) {
  return (
    <div className="no-print mb-3 flex flex-wrap items-end gap-2">
      <label className="block w-full sm:w-64"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Search</span>
        <span className="relative block"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input className={`${ctl} pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} /></span></label>
      <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">From</span><input type="date" className={ctl} value={from} max={fromMaxDate(to)} onChange={(e) => onRangeDateChange(e, setFrom)} /></label>
      <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">To</span><input type="date" className={ctl} value={to} min={from || undefined} max={maxFilterDate()} onChange={(e) => onRangeDateChange(e, setTo)} /></label>
      <label className="block w-44"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Bill type</span>
        <KeyboardSelect
          className={ctl}
          ariaLabel="Bill type"
          placeholder="With and without GST"
          value={type}
          onChange={setType}
          options={[
            { value: '', label: 'With and without GST' },
            { value: 'GST', label: 'With GST only' },
            { value: 'NOGST', label: 'Without GST only' },
          ]}
        /></label>
    </div>
  );
}
const inRange = (d: string, from: string, to: string) => (!from || d >= from) && (!to || d <= to);
const typeOk = (gst: any, type: string) => !type || (type === 'GST' ? !!gst : !gst);

function csvDownload(name: string, rows: unknown[][]) {
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
  const blob = new Blob(['﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

// ---------------------------------------------------------------------------
// Sub navigation
// ---------------------------------------------------------------------------
export function SalesSubNav({ value, onChange, counts }: { value: SalesSection; onChange: (s: SalesSection) => void; counts?: Partial<Record<SalesSection, string>> }) {
  return (
    <nav aria-label="Sales sections" className="print:hidden grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {SALES_SECTIONS.map((s) => {
        const Icon = s.icon; const active = s.id === value;
        return (
          <button key={s.id} type="button" onClick={() => onChange(s.id)} aria-current={active ? 'page' : undefined} title={s.sub}
            className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${active
              ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500 dark:border-indigo-400 dark:bg-indigo-950/50 dark:ring-indigo-400'
              : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'}`}>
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

function SalesNext({ from, onGo }: { from: SalesSection; onGo: (s: SalesSection) => void }) {
  const i = SALES_SECTIONS.findIndex((s) => s.id === from);
  const next = SALES_SECTIONS[i + 1];
  if (!next) return null;
  return (
    <div className="print:hidden flex flex-col items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center">
      <p className="text-sm text-slate-600 dark:text-slate-400">Next: <strong className="text-slate-900 dark:text-slate-100">{next.label}</strong> – {next.sub.toLowerCase()}.</p>
      <button type="button" onClick={() => onGo(next.id)} className={btnMain}>Go to {next.label} <ArrowRight className="h-4 w-4" /></button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The whole Sales module (used in the Purchase module's Sales tab and Production › Sales)
// ---------------------------------------------------------------------------
export function SalesModule({
  customers, invoices, balances, products, refreshKey, onNewSale, onOpenInvoice, onCustomerAdded, onChanged, notify,
}: {
  customers: any[]; invoices: any[]; balances: any[]; products: any[]; refreshKey: unknown;
  onNewSale: (gstBill: boolean, preset?: SalePreset) => void;
  onOpenInvoice: (id: number) => void;
  onCustomerAdded: (c: any) => void;
  onChanged: () => void;
  notify: (msg: string) => void;
}) {
  const [sec, setSec] = useState<SalesSection>(() => {
    const s = sessionStorage.getItem('erp.salesSec');
    return SALES_SECTIONS.some((x) => x.id === s) ? (s as SalesSection) : 'entry';
  });
  const go = (s: SalesSection) => { sessionStorage.setItem('erp.salesSec', s); setSec(s); window.scrollTo({ top: 0, behavior: 'smooth' }); };

  useEffect(() => {
    if (sec === 'entry') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (topModal() || hasEscLayer() || backButton()) return;
      const i = SALES_SECTIONS.findIndex((s) => s.id === sec);
      if (i > 0) {
        e.preventDefault();
        go(SALES_SECTIONS[i - 1].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sec]);
  const [returnFor, setReturnFor] = useState<number | null>(null);
  const [viewReturn, setViewReturn] = useState<number | null>(null);
  const [estimates, setEstimates] = useState<any[]>([]);
  const [returns, setReturns] = useState<any[]>([]);
  useEffect(() => {
    api('/api/sales-estimates').then(setEstimates).catch(() => {});
    api('/api/sales-returns').then(setReturns).catch(() => {});
  }, [refreshKey]);

  const openEst = estimates.filter((e) => e.status === 'OPEN').length;
  return (
    <div className="space-y-5">
      <SalesSubNav value={sec} onChange={go} counts={{
        list: `${invoices.length} sale${invoices.length === 1 ? '' : 's'} added`,
        estimate: `${estimates.length} estimate${estimates.length === 1 ? '' : 's'}${openEst ? ` · ${openEst} open` : ''}`,
        returns: `${returns.length} return${returns.length === 1 ? '' : 's'}`,
      }} />

      {sec === 'entry' && (<>
        <SalesPage customers={customers} invoices={invoices} balances={balances} onNewSale={(g) => onNewSale(g)} onOpenInvoice={onOpenInvoice} onCustomerAdded={onCustomerAdded} />
        <SalesNext from="entry" onGo={go} />
      </>)}
      {sec === 'list' && (<>
        <SalesList invoices={invoices} onOpen={onOpenInvoice} onReturn={(id) => { setReturnFor(id); go('return'); }} />
        <SalesNext from="list" onGo={go} />
      </>)}
      {sec === 'estimate' && (<>
        <Estimates estimates={estimates} customers={customers} products={products} balances={balances}
          onSaved={(e) => { notify(`Estimate ${e.number} saved – ₹${money(e.total)}, ${e.profit < 0 ? 'LOSS' : 'profit'} ₹${money(Math.abs(e.profit))}.`); onChanged(); }}
          onChanged={onChanged}
          onConvert={(e) => onNewSale(!!e.gst_bill, {
            estimate_id: e.id, estimate_number: e.number, customer_id: e.customer_id, gst_bill: !!e.gst_bill,
            lines: e.lines.map((l: any) => ({ product_id: l.product_id, description: l.description, qty: l.qty, rate: l.rate, disc_pct: l.disc_pct, gst_rate: l.gst_rate })),
          })} />
        <SalesNext from="estimate" onGo={go} />
      </>)}
      {sec === 'return' && (<>
        <SalesReturnForm invoices={invoices} presetInvoiceId={returnFor} refreshKey={refreshKey}
          onSaved={(r) => { setReturnFor(null); notify(`${r.number} saved – ₹${money(r.total)} ${r.gst_bill ? 'debit note (GST reversed)' : 'debit note (without GST)'} for ${r.customer_name}. Stock updated.`); setViewReturn(r.id); onChanged(); }} />
        <SalesNext from="return" onGo={go} />
      </>)}
      {sec === 'returns' && <ReturnList returns={returns} onView={setViewReturn} />}

      {viewReturn != null && <SalesReturnView id={viewReturn} onClose={() => setViewReturn(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5B Sales List – every sale added
// ---------------------------------------------------------------------------
function SalesList({ invoices, onOpen, onReturn }: { invoices: any[]; onOpen: (id: number) => void; onReturn: (id: number) => void }) {
  const [q, setQ] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [type, setType] = useState('');
  const list = invoices.filter((s) => typeOk(s.gst_bill, type) && inRange(s.date, from, to)
    && (!q.trim() || `${s.number} ${s.customer_name} ${s.customer_code}`.toLowerCase().includes(q.trim().toLowerCase())));
  const tot = list.reduce((a, s) => ({ taxable: a.taxable + s.taxable_amount, gst: a.gst + s.cgst + s.sgst + s.igst, net: a.net + s.net_receivable, ret: a.ret + s.returned }), { taxable: 0, gst: 0, net: 0, ret: 0 });

  return (
    <Panel title="Sales List" help="Every sale added – with GST and without GST. Open to print, or return goods from it."
      right={<button type="button" className={btnLine} onClick={() => csvDownload('sales-list.csv', [
        ['Bill no', 'Date', 'Type', 'Customer', 'Items', 'Payment', 'Taxable / amount', 'GST', 'Net', 'Returned'],
        ...list.map((s) => [s.number, s.date, s.gst_bill ? 'With GST' : 'Without GST', s.customer_name, s.items, MODE[s.payment_mode] ?? s.payment_mode, s.taxable_amount, r2(s.cgst + s.sgst + s.igst), s.net_receivable, s.returned]),
      ])}><Download className="h-3.5 w-3.5" /> Excel</button>}>
      <Filters {...{ q, setQ, from, setFrom, to, setTo, type, setType }} placeholder="Bill no, customer…" />
      {list.length === 0 ? <Empty>{invoices.length ? 'No sale matches.' : 'No sales yet. Make one in Sales Entry.'}</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-sm">
            <thead><tr className={theadRow}>
              <th className={`${th} pl-4`}>Bill</th><th className={th}>Customer</th><th className={th}>Type</th><th className={th}>Payment</th>
              <th className={`${th} text-right`}>Taxable</th><th className={`${th} text-right`}>GST</th><th className={`${th} text-right`}>Net</th><th className={`${th} text-right`}>Returned</th><th className="py-2" />
            </tr></thead>
            <tbody>
              {list.map((s) => {
                const gst = !!s.gst_bill;
                const fullyBack = s.returned > 0 && s.returned >= s.net_receivable - 1;
                return (
                  <tr key={s.id} className={`border-b-2 border-white transition-colors dark:border-slate-900 ${typeRow(gst)}`}>
                    <td className={`py-2 pl-3 pr-3 ${typeBar(gst)}`}><div className="font-semibold">{s.number}</div><div className="text-xs text-slate-500 dark:text-slate-400">{dmy(s.date)} · {s.items} item{s.items === 1 ? '' : 's'}</div></td>
                    <td className="py-2 pr-3"><div>{s.customer_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{s.customer_code}</div></td>
                    <td className="py-2 pr-3"><BillTypeChip gst={gst} /></td>
                    <td className="py-2 pr-3">{MODE[s.payment_mode] ?? s.payment_mode}</td>
                    <td className={numc}>{money(s.taxable_amount)}</td>
                    <td className={numc}>{gst ? money(s.cgst + s.sgst + s.igst) : '–'}</td>
                    <td className={`${numc} font-semibold`}>{rupees(s.net_receivable)}</td>
                    <td className={numc}>{s.returned ? rupees(s.returned) : '–'}</td>
                    <td className="py-2 pr-2 text-right">
                      <span className="inline-flex gap-1.5">
                        <button type="button" onClick={() => onOpen(s.id)} className={btnLine}><Printer className="h-3.5 w-3.5" /> View</button>
                        {!fullyBack && <button type="button" onClick={() => onReturn(s.id)} className={btnLine} title="Goods returned by the customer"><RotateCcw className="h-3.5 w-3.5" /> Return</button>}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="border-t-2 border-slate-200 font-semibold dark:border-slate-700">
              <td className="py-2 pl-4 pr-3" colSpan={4}>{list.length} sale{list.length === 1 ? '' : 's'}</td>
              <td className={numc}>{money(tot.taxable)}</td><td className={numc}>{money(tot.gst)}</td><td className={numc}>{rupees(tot.net)}</td><td className={numc}>{tot.ret ? rupees(tot.ret) : '–'}</td><td />
            </tr></tfoot>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// 5C Estimation – price offer with profit / loss per product
// ---------------------------------------------------------------------------
const EST_STATUS: Record<string, string> = {
  OPEN: 'border border-indigo-300 text-indigo-800 dark:border-indigo-700 dark:text-indigo-200',
  CONVERTED: 'bg-blue-600 text-white',
  CANCELLED: 'bg-slate-200 text-slate-600 line-through dark:bg-slate-700 dark:text-slate-300',
};

function Estimates({ estimates, customers, products, balances, onSaved, onChanged, onConvert }: {
  estimates: any[]; customers: any[]; products: any[]; balances: any[];
  onSaved: (e: any) => void; onChanged: () => void; onConvert: (e: any) => void;
}) {
  const [form, setForm] = useState(false);
  const [view, setView] = useState<number | null>(null);
  const [cancelId, setCancelId] = useState<number | null>(null);
  const [cancelWhy, setCancelWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [type, setType] = useState('');
  const list = estimates.filter((e) => typeOk(e.gst_bill, type) && inRange(e.date, from, to)
    && (!q.trim() || `${e.number} ${e.customer_name}`.toLowerCase().includes(q.trim().toLowerCase())));

  const convert = async (id: number) => {
    setErr(null);
    try { onConvert(await api(`/api/sales-estimates/${id}`)); } catch (x: any) { setErr(x.message); }
  };
  const cancel = async () => {
    setErr(null);
    try {
      await api(`/api/sales-estimates/${cancelId}/cancel`, { method: 'POST', body: JSON.stringify({ reason: cancelWhy }) });
      setCancelId(null); setCancelWhy(''); onChanged();
    } catch (x: any) { setErr(x.message); }
  };

  return (
    <Panel title="Estimation" help="A price offer for a customer. Each product shows our purchase cost and the profit or LOSS at your selling rate. No stock moves until you convert it into a sale."
      right={<button type="button" onClick={() => setForm(true)} className={btnMain} disabled={!customers.length} title={customers.length ? undefined : 'Add a customer first (in Sales Entry)'}><Calculator className="h-4 w-4" /> New Estimate</button>}>
      <Err msg={err} />
      <Filters {...{ q, setQ, from, setFrom, to, setTo, type, setType }} placeholder="Estimate no, customer…" />
      {list.length === 0 ? <Empty>{estimates.length ? 'No estimate matches.' : <>No estimates yet. Press <strong>New Estimate</strong>.</>}</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-sm">
            <thead><tr className={theadRow}>
              <th className={`${th} pl-4`}>Estimate</th><th className={th}>Customer</th><th className={th}>Type</th><th className={th}>Status</th>
              <th className={`${th} text-right`}>Total</th><th className={`${th} text-right`}>Our cost</th><th className={`${th} text-right`}>Profit / loss</th><th className="py-2" />
            </tr></thead>
            <tbody>
              {list.map((e) => {
                const loss = e.profit < 0;
                return (
                  <React.Fragment key={e.id}>
                    <tr className={`border-b-2 border-white transition-colors dark:border-slate-900 ${loss ? 'bg-amber-50 dark:bg-amber-900/20' : 'bg-blue-50/60 dark:bg-blue-950/25'}`}>
                      <td className={`py-2 pl-3 pr-3 border-l-4 ${loss ? 'border-l-amber-500' : 'border-l-blue-500'}`}>
                        <div className="font-semibold">{e.number}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">{dmy(e.date)}{e.valid_until ? ` · valid till ${dmy(e.valid_until)}` : ''} · {e.items} item{e.items === 1 ? '' : 's'}</div>
                      </td>
                      <td className="py-2 pr-3">{e.customer_name}</td>
                      <td className="py-2 pr-3"><BillTypeChip gst={!!e.gst_bill} /></td>
                      <td className="py-2 pr-3">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${EST_STATUS[e.status]}`}>{e.status === 'OPEN' ? 'Open' : e.status === 'CONVERTED' ? 'Sold' : 'Cancelled'}</span>
                        {e.invoice_number && <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">→ {e.invoice_number}</div>}
                      </td>
                      <td className={`${numc} font-semibold`}>{rupees(e.total)}</td>
                      <td className={numc}>{rupees(e.cost_total)}</td>
                      <td className={`${numc} font-semibold ${plCls(e.profit)}`}>
                        {loss ? '−' : '+'}{rupees(Math.abs(e.profit))}
                        {e.loss_lines > 0 && <div className="text-xs font-medium text-amber-800 dark:text-amber-300">{e.loss_lines} item{e.loss_lines > 1 ? 's' : ''} below cost</div>}
                      </td>
                      <td className="py-2 pr-2 text-right">
                        <span className="inline-flex flex-wrap justify-end gap-1.5">
                          <button type="button" onClick={() => setView(e.id)} className={btnLine}><Printer className="h-3.5 w-3.5" /> View</button>
                          {e.status === 'OPEN' && <>
                            <button type="button" onClick={() => convert(e.id)} className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-xs font-semibold text-white hover:bg-indigo-700"><ShoppingCart className="h-3.5 w-3.5" /> Convert to sale</button>
                            <button type="button" onClick={() => { setCancelId(e.id); setCancelWhy(''); }} className={btnLine}><XCircle className="h-3.5 w-3.5" /> Cancel</button>
                          </>}
                        </span>
                      </td>
                    </tr>
                    {cancelId === e.id && (
                      <tr className="border-b-2 border-white dark:border-slate-900"><td colSpan={8} className="bg-slate-50 px-4 py-2 dark:bg-slate-800/50">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">Why cancel {e.number}? *</span>
                          <input className={`${ctl} max-w-md flex-1`} value={cancelWhy} onChange={(x) => setCancelWhy(x.target.value)} maxLength={300} autoFocus placeholder="e.g. Customer bought elsewhere" />
                          <button type="button" onClick={cancel} disabled={cancelWhy.trim().length < 5} className={btnMain}>Cancel estimate</button>
                          <button type="button" onClick={() => setCancelId(null)} className={btnLine}>Keep</button>
                        </div>
                      </td></tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {form && <EstimateForm customers={customers} products={products} balances={balances} onClose={() => setForm(false)} onSaved={(e) => { setForm(false); setView(e.id); onSaved(e); }} />}
      {view != null && <EstimateView id={view} onClose={() => setView(null)} />}
    </Panel>
  );
}

type ERow = { product_id: string; qty: string; rate: string; disc_pct: string; gst_rate: string };
const EMPTY_EROW: ERow = { product_id: '', qty: '', rate: '', disc_pct: '', gst_rate: '' };

function EstimateForm({ customers, products, balances, onClose, onSaved }: { customers: any[]; products: any[]; balances: any[]; onClose: () => void; onSaved: (e: any) => void }) {
  const [h, setH] = useState({ customer_id: '', date: todayLocal(), valid_until: '', notes: '' });
  const [gstBill, setGstBill] = useState(true);
  const [rows, setRows] = useState<ERow[]>([{ ...EMPTY_EROW }]);
  const [extra, setExtra] = useState({ discount: '', freight: '' });
  const [costs, setCosts] = useState<Record<string, { last_rate: number; avg_rate: number }>>({});
  const [mrps, setMrps] = useState<Record<string, number>>({});
  const [nextNo, setNextNo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api('/api/sales/cost-rates').then(setCosts).catch(() => {});
    api('/api/next-number/estimate').then((r) => setNextNo(r.number)).catch(() => {});
    api('/api/stock/batches').then((bs: any[]) => {
      const m: Record<string, number> = {};
      for (const b of bs) if (b.mrp) m[b.product_id] = b.mrp;
      setMrps(m);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const customer = customers.find((c) => String(c.id) === h.customer_id);
  const interState = customer ? customer.state_code !== COMPANY_STATE_CODE : false;
  const stockOf = (id: string) => balances.filter((b) => String(b.product_id) === id && ['FINISHED_GOODS_STORE', 'RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'WIP_LINE'].includes(b.store)).reduce((s, b) => s + b.qty, 0);
  const t = useMemo(() => calcPurchase({
    inter_state: interState, discount: num(extra.discount), freight: num(extra.freight),
    lines: rows.map((r) => ({ qty: num(r.qty), rate: num(r.rate), gst_rate: gstBill ? num(r.gst_rate) : 0, disc_pct: num(r.disc_pct) })),
  }), [rows, extra, interState, gstBill]);
  const lineCost = (r: ERow) => (costs[r.product_id]?.last_rate ?? 0) * num(r.qty);
  const lineProfit = (r: ERow, i: number) => r2(t.lines[i].taxable - lineCost(r));
  const used = rows.map((r, i) => ({ r, i })).filter((x) => x.r.product_id);
  const costTotal = r2(used.reduce((s, x) => s + lineCost(x.r), 0));
  const profit = r2(t.taxable_amount - t.discount + t.freight - costTotal);
  const lossCount = used.filter((x) => costs[x.r.product_id] && lineProfit(x.r, x.i) < 0).length;
  const setRow = (i: number, p: Partial<ERow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (!customer) { setErr('Select the customer.'); return; }
    if (!used.length) { setErr('Add at least one product.'); return; }
    const bad = used.find((x) => !(num(x.r.qty) > 0) || !(num(x.r.rate) > 0));
    if (bad) { setErr(`Row ${bad.i + 1}: enter quantity and selling rate.`); return; }
    setSaving(true);
    try {
      onSaved(await api('/api/sales-estimates', { method: 'POST', body: JSON.stringify({
        customer_id: customer.id, date: h.date, valid_until: h.valid_until || null, gst_bill: gstBill, notes: h.notes,
        discount: num(extra.discount), freight: num(extra.freight),
        lines: used.map(({ r }) => ({ product_id: Number(r.product_id), qty: num(r.qty), rate: num(r.rate), disc_pct: num(r.disc_pct), gst_rate: gstBill ? num(r.gst_rate) : 0 })),
      }) }));
    } catch (x: any) { setErr(x.message); } finally { setSaving(false); }
  };

  const cell = 'w-full rounded border border-slate-300 bg-white px-1.5 py-1 text-right text-sm tabular-nums outline-none focus:border-indigo-500 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950';
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form onSubmit={save} className="w-full max-w-7xl rounded-xl bg-white shadow-xl dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h2 className="flex flex-wrap items-center gap-3 text-base font-semibold text-slate-900 dark:text-slate-100">
            <Calculator className="h-5 w-5 text-indigo-500" /> New Estimate <span className="font-mono text-sm font-normal text-slate-500">{nextNo}</span>
            <span className="inline-flex rounded-lg border border-slate-300 p-0.5 text-xs dark:border-slate-700" role="group" aria-label="Bill type">
              {[true, false].map((g) => (
                <button key={String(g)} type="button" onClick={() => setGstBill(g)} aria-pressed={gstBill === g}
                  className={`rounded-md px-2.5 py-1 font-semibold ${gstBill === g ? (g ? 'bg-indigo-600 text-white' : 'bg-slate-700 text-white dark:bg-slate-200 dark:text-slate-900') : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>{g ? 'With GST' : 'Without GST'}</button>
              ))}
            </span>
          </h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="grid gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4 dark:border-slate-800 dark:bg-slate-800/50 md:grid-cols-4">
          <label className="block md:col-span-2"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Customer *</span>
            <KeyboardSelect
              className={ctl}
              ariaLabel="Customer"
              placeholder="Select customer…"
              autoFocus
              value={h.customer_id}
              onChange={(v) => setH({ ...h, customer_id: v })}
              options={customers.map((c) => ({ value: String(c.id), label: `${c.name} (${c.code})` }))}
            /></label>
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Estimate date *</span><input type="date" className={ctl} value={h.date} max={todayLocal()} onChange={(e) => setH({ ...h, date: e.target.value })} /></label>
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Valid until</span><input type="date" className={ctl} value={h.valid_until} min={h.date} onChange={(e) => setH({ ...h, valid_until: e.target.value })} /></label>
        </div>
        <div className="overflow-x-auto px-5 py-3">
          <table className="w-full min-w-[1150px] text-sm">
            <thead><tr className="border-b border-slate-300 bg-slate-100 text-left text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
              <th className="w-8 px-1.5 py-2">#</th><th className="px-1.5">Product</th><th className="w-20 px-1.5 text-right">In stock</th><th className="w-20 px-1.5 text-right">Qty</th>
              <th className="w-24 px-1.5 text-right">Selling rate</th><th className="w-16 px-1.5 text-right">Disc %</th><th className="w-16 px-1.5 text-right">GST %</th>
              <th className="w-28 px-1.5 text-right">Taxable</th><th className="w-24 px-1.5 text-right">Our cost / unit</th><th className="w-28 px-1.5 text-right">Profit / loss</th><th className="w-8" />
            </tr></thead>
            <tbody>
              {rows.map((r, i) => {
                const c = t.lines[i]; const p = products.find((x) => String(x.id) === r.product_id);
                const cost = costs[r.product_id]?.last_rate; const pl = r.product_id ? lineProfit(r, i) : 0;
                const unitSell = num(r.qty) > 0 ? c.taxable / num(r.qty) : 0;
                const loss = !!r.product_id && cost != null && num(r.qty) > 0 && num(r.rate) > 0 && pl < 0;
                const stock = r.product_id ? r2(stockOf(r.product_id)) : 0;
                return (
                  <tr key={i} className={`border-b border-slate-200 dark:border-slate-800 ${loss ? 'bg-amber-50 dark:bg-amber-900/20' : ''}`}>
                    <td className={`px-1.5 text-slate-500 ${loss ? 'border-l-4 border-l-amber-500' : 'border-l-4 border-l-transparent'}`}>{i + 1}</td>
                    <td className="py-1 pr-1.5">
                      <KeyboardSelect
                        className={`${ctl} py-1`}
                        ariaLabel={`Product row ${i + 1}`}
                        placeholder={i === 0 ? 'Choose product…' : 'Add product…'}
                        value={r.product_id}
                        onChange={(v) => {
                          const x = products.find((q) => String(q.id) === v);
                          setRow(i, { product_id: v, gst_rate: x ? String(Math.round(x.gst_rate)) : '', rate: mrps[v] ? String(Math.round(mrps[v])) : r.rate });
                          if (i === rows.length - 1 && v) setRows((rs) => [...rs, { ...EMPTY_EROW }]);
                        }}
                        options={products.map((x) => ({ value: String(x.id), label: `${x.sku} – ${x.name}` }))}
                      />
                    </td>
                    <td className={`px-1.5 text-right tabular-nums ${r.product_id && num(r.qty) > stock ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-slate-500'}`} title={r.product_id && num(r.qty) > stock ? 'Not enough in stock now' : undefined}>{r.product_id ? `${stock} ${p?.unit ?? ''}` : ''}</td>
                    <td><input className={cell} inputMode="decimal" value={r.qty} disabled={!r.product_id} onChange={(e) => setRow(i, { qty: e.target.value.replace(/[^\d.]/g, '') })} /></td>
                    <td><input className={cell} inputMode="decimal" value={r.rate} disabled={!r.product_id} onChange={(e) => setRow(i, { rate: e.target.value.replace(/[^\d.]/g, '') })} /></td>
                    <td><input className={cell} inputMode="decimal" value={r.disc_pct} disabled={!r.product_id} onChange={(e) => setRow(i, { disc_pct: e.target.value.replace(/[^\d.]/g, '') })} /></td>
                    <td><input className={cell} inputMode="decimal" value={gstBill ? r.gst_rate : (r.product_id ? '0' : '')} disabled={!r.product_id || !gstBill} onChange={(e) => setRow(i, { gst_rate: e.target.value.replace(/[^\d.]/g, '') })} /></td>
                    <td className="px-1.5 text-right tabular-nums">{r.product_id ? money(c.taxable) : ''}</td>
                    <td className="px-1.5 text-right tabular-nums text-slate-600 dark:text-slate-400">{!r.product_id ? '' : cost == null ? <span className="text-xs">not bought yet</span> : money(cost)}</td>
                    <td className={`px-1.5 text-right font-semibold tabular-nums ${plCls(pl)}`}>
                      {r.product_id && num(r.qty) > 0 && num(r.rate) > 0 && cost != null ? <>
                        {pl < 0 ? '−' : '+'}{money(Math.abs(pl))}
                        <div className="text-[11px] font-medium">{pl < 0 ? `LOSS ${money(cost - unitSell)}/unit` : c.taxable ? `${Math.round((pl / c.taxable) * 100)}% margin` : ''}</div>
                      </> : ''}
                    </td>
                    <td>{rows.length > 1 && r.product_id && <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label={`Remove row ${i + 1}`}><Trash2 className="h-4 w-4" /></button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Our cost = latest purchase rate (after discount, before GST). Profit / loss = taxable value − cost. Rows below cost are amber.</p>
        </div>
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-800/50">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-8">
            {[['Taxable', t.taxable_amount], ['GST', r2(t.cgst + t.sgst + t.igst)]].map(([k, v]) => (
              <div key={k as string} className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900"><div className="text-xs text-slate-500">{k}</div><div className="font-medium tabular-nums">{money(v as number)}</div></div>
            ))}
            {(['discount', 'freight'] as const).map((k) => (
              <label key={k} className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900"><span className="block text-xs text-slate-500">{k === 'discount' ? 'Bill discount' : 'Freight'}</span>
                <input className="w-full bg-transparent text-right text-sm tabular-nums outline-none" inputMode="decimal" placeholder="0.00" value={extra[k]} onChange={(e) => setExtra({ ...extra, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></label>
            ))}
            <div className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900"><div className="text-xs text-slate-500">Estimate total</div><div className="text-base font-bold tabular-nums">{money(t.invoice_value)}</div></div>
            <div className="rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900"><div className="text-xs text-slate-500">Our cost</div><div className="font-medium tabular-nums">{money(costTotal)}</div></div>
            <div className={`col-span-2 rounded px-2 py-1 ${profit < 0 ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:ring-amber-800' : 'bg-blue-100 text-blue-900 ring-1 ring-blue-300 dark:bg-blue-950/60 dark:text-blue-200 dark:ring-blue-800'}`}>
              <div className="text-xs">{profit < 0 ? 'LOSS on this estimate' : 'Profit on this estimate'}{lossCount ? ` · ${lossCount} item${lossCount > 1 ? 's' : ''} below cost` : ''}</div>
              <div className="text-base font-bold tabular-nums">{profit < 0 ? '−' : '+'}{money(Math.abs(profit))}</div>
            </div>
          </div>
          <label className="mt-2 block"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Notes for the customer</span><input className={ctl} value={h.notes} maxLength={500} onChange={(e) => setH({ ...h, notes: e.target.value })} /></label>
          <div className="mt-2"><Err msg={err} /></div>
          <div className="mt-3 flex justify-end gap-2">
            <button type="submit" disabled={saving} className={btnMain}>{saving ? 'Saving…' : 'Save estimate'}</button>
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium dark:border-slate-700 dark:bg-slate-900">Close</button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/** Printable estimate. Cost and profit columns are for us only – they are not printed. */
function EstimateView({ id, onClose }: { id: number; onClose: () => void }) {
  const [e, setE] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/sales-estimates/${id}`).then(setE).catch((x) => setErr(x.message)); }, [id]);
  useEffect(() => { const k = (x: KeyboardEvent) => x.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const thc = 'border border-slate-300 px-1.5 py-1 text-left text-xs font-semibold';
  const tdc = 'border border-slate-300 px-1.5 py-1 text-sm';
  return createPortal(
    <div className="print-area fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 print:static print:bg-white print:p-0" onMouseDown={(x) => x.target === x.currentTarget && onClose()}>
      <div className="my-6 w-full max-w-5xl rounded-xl bg-white text-slate-900 shadow-xl print:my-0 print:shadow-none">
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <span className="text-sm text-slate-500">Estimate – the cost and profit columns are for you only and are not printed</span>
          <div className="flex gap-2">
            <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"><Printer className="h-4 w-4" /> Print for customer</button>
            <button onClick={onClose} className="rounded p-1 hover:bg-slate-100" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>
        {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {e && (
          <div className="space-y-4 p-6">
            <div className="text-center"><div className="text-lg font-bold tracking-wide">ESTIMATE</div><div className="text-xs text-slate-500">{e.gst_bill ? 'Prices with GST' : 'Without GST'} · This is not a tax invoice</div></div>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="rounded border border-slate-300 p-3">
                <div className="text-xs font-semibold uppercase text-slate-500">For</div>
                <div className="font-semibold">{e.customer_name} <span className="font-normal text-slate-500">({e.customer_code})</span></div>
                <div>{fullAddress({ address: e.customer_address, state_code: e.customer_state_code, pincode: e.customer_pincode })}</div>
                <div>Phone: {e.customer_phone}{e.customer_gstin ? ` · GSTIN ${e.customer_gstin}` : ''}</div>
              </div>
              <div className="grid grid-cols-[110px_1fr] content-start gap-y-0.5 rounded border border-slate-300 p-3">
                <span className="text-slate-500">Estimate No.</span><strong>{e.number}</strong>
                <span className="text-slate-500">Date</span><span>{dmy(e.date)}</span>
                {e.valid_until && <><span className="text-slate-500">Valid until</span><span>{dmy(e.valid_until)}</span></>}
                <span className="text-slate-500">Status</span><span>{e.status === 'OPEN' ? 'Open' : e.status === 'CONVERTED' ? `Sold – ${e.invoice_number}` : `Cancelled – ${e.cancel_reason}`}</span>
              </div>
            </div>
            <table className="w-full border-collapse">
              <thead className="bg-slate-100"><tr>
                <th className={thc}>#</th><th className={thc}>Item</th><th className={`${thc} text-right`}>Qty</th><th className={`${thc} text-right`}>Rate</th><th className={`${thc} text-right`}>Disc</th>
                <th className={`${thc} text-right`}>{e.gst_bill ? 'Taxable' : 'Amount'}</th>{!!e.gst_bill && <th className={`${thc} text-right`}>GST</th>}
                <th className={`${thc} no-print text-right`}>Our cost</th><th className={`${thc} no-print text-right`}>Profit / loss</th>
              </tr></thead>
              <tbody>
                {e.lines.map((l: any) => (
                  <tr key={l.id} className={l.profit < 0 && l.cost_rate > 0 ? 'bg-amber-50 print:bg-white' : ''}>
                    <td className={tdc}>{l.line_no}</td>
                    <td className={tdc}><div className="font-medium">{l.description}</div><div className="text-xs text-slate-500">{l.item_code}{l.hsn_code ? ` · HSN ${l.hsn_code}` : ''}</div></td>
                    <td className={`${tdc} text-right`}>{l.qty} {l.unit}</td><td className={`${tdc} text-right`}>{money(l.rate)}</td>
                    <td className={`${tdc} text-right`}>{l.disc_amt ? money(l.disc_amt) : ''}</td><td className={`${tdc} text-right`}>{money(l.taxable)}</td>
                    {!!e.gst_bill && <td className={`${tdc} text-right`}>{money(l.tax)} <span className="text-xs text-slate-500">({l.gst_rate}%)</span></td>}
                    <td className={`${tdc} no-print text-right`}>{l.cost_rate ? money(l.cost_value) : '–'}</td>
                    <td className={`${tdc} no-print text-right font-semibold ${l.profit < 0 ? 'text-amber-800' : 'text-blue-700'}`}>{l.cost_rate ? `${l.profit < 0 ? '−' : '+'}${money(Math.abs(l.profit))}` : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="space-y-2">
                <div className="rounded border border-slate-300 p-3"><span className="text-xs font-semibold uppercase text-slate-500">Amount in words</span><div className="font-medium">{inWords(e.total)}</div></div>
                {e.notes && <div className="text-sm">Note: {e.notes}</div>}
                <div className={`no-print rounded p-3 font-semibold ${e.profit < 0 ? 'bg-amber-100 text-amber-900' : 'bg-blue-100 text-blue-900'}`}>
                  Our cost ₹{money(e.cost_total)} · {e.profit < 0 ? 'LOSS' : 'Profit'} ₹{money(Math.abs(e.profit))}{e.loss_lines ? ` · ${e.loss_lines} item(s) below cost` : ''}
                </div>
              </div>
              <table className="w-full border-collapse"><tbody>
                {[['Taxable amount', e.taxable_amount], ['CGST', e.cgst], ['SGST', e.sgst], ['IGST', e.igst], ['Discount', -e.discount], ['Freight', e.freight], ['Round off', e.round_off]]
                  .filter(([k, v]) => v !== 0 || k === 'Taxable amount').map(([k, v]) => <tr key={k as string}><td className={tdc}>{k}</td><td className={`${tdc} text-right`}>{money(v as number)}</td></tr>)}
                <tr className="bg-slate-100"><td className={`${tdc} font-bold`}>Estimate total</td><td className={`${tdc} text-right text-base font-bold`}>₹{money(e.total)}</td></tr>
              </tbody></table>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// 5D Sales Return – reason mandatory; with GST → credit note, without GST → return
// ---------------------------------------------------------------------------
function SalesReturnForm({ invoices, presetInvoiceId, refreshKey, onSaved }: { invoices: any[]; presetInvoiceId: number | null; refreshKey: unknown; onSaved: (r: any) => void }) {
  const [opts, setOpts] = useState<{ reasons: Record<string, string> } | null>(null);
  const [invoiceId, setInvoiceId] = useState(presetInvoiceId ? String(presetInvoiceId) : '');
  const [sale, setSale] = useState<any>(null);
  const [rows, setRows] = useState<Record<number, { qty: string; condition: string }>>({});
  const [date, setDate] = useState(todayLocal());
  const [reasonCode, setReasonCode] = useState('');
  const [reason, setReason] = useState('');
  const [refund, setRefund] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { api('/api/sales/return-options').then(setOpts).catch(() => {}); }, []);
  useEffect(() => { if (presetInvoiceId) setInvoiceId(String(presetInvoiceId)); }, [presetInvoiceId]);
  useEffect(() => {
    setSale(null); setRows({}); setErr(null);
    if (!invoiceId) return;
    api(`/api/sales-invoices/${invoiceId}/returnable`).then((s) => {
      setSale(s);
      setRefund(s.payment_mode === 'CREDIT' ? 'ADJUST' : 'CASH');
      const r: Record<number, { qty: string; condition: string }> = {};
      for (const l of s.lines) r[l.id] = { qty: '', condition: 'GOOD' };
      setRows(r);
    }).catch((x) => setErr(x.message));
  }, [invoiceId, refreshKey]);

  const gst = !!sale?.gst_bill;
  const calc = (sale?.lines ?? []).map((l: any) => {
    const q = Math.min(num(rows[l.id]?.qty ?? ''), l.returnable);
    const f = l.qty ? q / l.qty : 0;
    return { l, q, taxable: r2(l.taxable * f), tax: r2((l.cgst + l.sgst + l.igst) * f) };
  });
  const taxable = r2(calc.reduce((s: number, x: any) => s + x.taxable, 0));
  const tax = r2(calc.reduce((s: number, x: any) => s + x.tax, 0));
  const total = Math.round(taxable + tax);
  const over = (sale?.lines ?? []).find((l: any) => num(rows[l.id]?.qty ?? '') > l.returnable);
  const any = calc.some((x: any) => x.q > 0);

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (!sale) { setErr('Choose the sale the goods came from.'); return; }
    if (over) { setErr(`${over.description}: only ${over.returnable} ${over.unit} can be returned.`); return; }
    if (!any) { setErr('Enter the quantity returned for at least one item.'); return; }
    if (!reasonCode) { setErr('Choose the reason type – it is mandatory.'); return; }
    if (reason.trim().length < 5) { setErr('Write the reason (at least 5 letters) – it is mandatory.'); return; }
    setSaving(true);
    try {
      const r = await api('/api/sales-returns', { method: 'POST', body: JSON.stringify({
        invoice_id: sale.id, date, reason_code: reasonCode, reason: reason.trim(), refund_mode: refund,
        lines: calc.filter((x: any) => x.q > 0).map((x: any) => ({ line_id: x.l.id, qty: x.q, condition: rows[x.l.id].condition })),
      }) });
      setInvoiceId(''); setReason(''); setReasonCode('');
      onSaved(r);
    } catch (x: any) { setErr(x.message); } finally { setSaving(false); }
  };

  const sellable = invoices.filter((s) => !(s.returned > 0 && s.returned >= s.net_receivable - 1));
  return (
    <Panel title="Debit Note" help="Goods coming back from a customer. A bill with GST gets a debit note with GST (GST is reduced); a bill without GST gets a debit note without GST. The reason is mandatory.">
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-3 md:grid-cols-3">
          <label className="block md:col-span-2"><span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Sale the goods came from *</span>
            <KeyboardSelect
              className={ctl}
              ariaLabel="Sale the goods came from"
              placeholder="Choose the sale…"
              value={invoiceId}
              onChange={setInvoiceId}
              options={sellable.map((s) => ({
                value: String(s.id),
                label: `${s.number} · ${s.customer_name} · ${dmy(s.date)} · ₹${money(s.net_receivable)} · ${s.gst_bill ? 'With GST' : 'Without GST'}`,
              }))}
            /></label>
          <label className="block"><span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Return date *</span>
            <input type="date" className={ctl} value={date} min={sale?.date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} /></label>
        </div>

        {sale && (<>
          <div className={`flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm ${typeRow(gst)} ${typeBar(gst)}`}>
            <BillTypeChip gst={gst} />
            <span>{sale.customer_name} · sold {dmy(sale.date)} · {MODE[sale.payment_mode] ?? sale.payment_mode}</span>
            <span className="font-semibold">→ {gst ? 'Debit note with GST (GST will be reversed)' : 'Debit note without GST'}</span>
            {sale.returned_total > 0 && <span className="text-slate-600 dark:text-slate-400">Already returned: ₹{money(sale.returned_total)}</span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead><tr className={theadRow}>
                <th className={th}>Item</th><th className={`${th} text-right`}>Sold</th><th className={`${th} text-right`}>Already returned</th><th className={`${th} text-right`}>Can return</th>
                <th className={`${th} w-28 text-right`}>Return qty</th><th className={`${th} w-40`}>Condition</th><th className={`${th} text-right`}>Value{gst ? ' + GST' : ''}</th>
              </tr></thead>
              <tbody>
                {calc.map(({ l, taxable: tx, tax: tg }: any) => {
                  const bad = num(rows[l.id]?.qty ?? '') > l.returnable;
                  return (
                    <tr key={l.id} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="py-2 pr-3"><div className="font-medium">{l.description}</div><div className="text-xs text-slate-500 dark:text-slate-400">{l.item_code}{l.batch_no ? ` · batch ${l.batch_no}` : ''} · {rupees(l.unit_value)}/{l.unit}</div></td>
                      <td className={numc}>{l.qty} {l.unit}</td><td className={numc}>{l.returned || '–'}</td><td className={`${numc} font-semibold`}>{l.returnable}</td>
                      <td className="py-2 pr-3"><input className={`${ctl} py-1 text-right ${bad ? '!border-amber-500' : ''}`} inputMode="decimal" disabled={l.returnable <= 0} placeholder="0"
                        value={rows[l.id]?.qty ?? ''} onChange={(e) => setRows({ ...rows, [l.id]: { ...rows[l.id], qty: e.target.value.replace(/[^\d.]/g, '') } })} /></td>
                      <td className="py-2 pr-3"><KeyboardSelect
                        className={`${ctl} py-1`}
                        ariaLabel={`Condition (${l.description})`}
                        placeholder="Choose condition…"
                        value={rows[l.id]?.condition ?? 'GOOD'}
                        onChange={(v) => setRows({ ...rows, [l.id]: { ...rows[l.id], condition: v } })}
                        options={[
                          { value: 'GOOD', label: 'Good – back to stock' },
                          { value: 'DAMAGED', label: 'Damaged – to damaged area' },
                        ]}
                      /></td>
                      <td className={numc}>{tx ? <>{money(tx)}{gst && tg ? <span className="text-xs text-slate-500"> + {money(tg)}</span> : ''}</> : '–'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <label className="block"><span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Reason type *</span>
              <KeyboardSelect
                className={ctl}
                ariaLabel="Reason type"
                placeholder="Choose why it came back…"
                value={reasonCode}
                onChange={setReasonCode}
                options={Object.entries(opts?.reasons ?? {}).map(([k, v]) => ({ value: k, label: v }))}
              /></label>
            <label className="block md:col-span-2"><span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Reason – what happened *</span>
              <input className={ctl} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. 2 pieces cracked on delivery – customer showed photos" /></label>
            <label className="block"><span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Money back by *</span>
              <KeyboardSelect
                className={ctl}
                ariaLabel="Money back by"
                placeholder="Choose refund mode…"
                value={refund}
                onChange={setRefund}
                options={[
                  ...(sale.payment_mode === 'CREDIT' ? [{ value: 'ADJUST', label: 'Adjust in customer account (reduce what they owe)' }] : []),
                  { value: 'CASH', label: 'Cash' },
                  { value: 'UPI', label: 'UPI' },
                  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
                  { value: 'CARD', label: 'Card' },
                ]}
              /></label>
            <div className="md:col-span-2 grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800"><div className="text-xs text-slate-500">{gst ? 'Taxable value' : 'Amount'}</div><div className="font-semibold tabular-nums">{rupees(taxable)}</div></div>
              <div className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800"><div className="text-xs text-slate-500">GST reversed</div><div className="font-semibold tabular-nums">{gst ? rupees(tax) : 'No GST'}</div></div>
              <div className="rounded-lg bg-indigo-50 px-3 py-2 ring-1 ring-indigo-200 dark:bg-indigo-950/40 dark:ring-indigo-900"><div className="text-xs text-indigo-800 dark:text-indigo-200">Total to give back</div><div className="text-lg font-bold tabular-nums">{rupees(total)}</div></div>
            </div>
          </div>
        </>)}
        <Err msg={err} />
        <div className="flex justify-end">
          <button type="submit" disabled={saving || !sale || !any || !reasonCode || reason.trim().length < 5 || !!over} className={btnMain}>
            <ReceiptText className="h-4 w-4" /> {saving ? 'Saving…' : 'Save debit note'}
          </button>
        </div>
      </form>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// 5E Return List
// ---------------------------------------------------------------------------
function ReturnList({ returns, onView }: { returns: any[]; onView: (id: number) => void }) {
  const [q, setQ] = useState(''); const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(todayLocal()); const [type, setType] = useState('');
  const list = returns.filter((r) => typeOk(r.gst_bill, type) && inRange(r.date, from, to)
    && (!q.trim() || `${r.number} ${r.invoice_number} ${r.customer_name} ${r.reason}`.toLowerCase().includes(q.trim().toLowerCase())));
  const tot = list.reduce((a, r) => ({ taxable: a.taxable + r.taxable_amount, gst: a.gst + r.cgst + r.sgst + r.igst, total: a.total + r.total }), { taxable: 0, gst: 0, total: 0 });
  return (
    <Panel title="Return List" help="Every debit note – with GST and without GST – with the reason."
      right={<button type="button" className={btnLine} onClick={() => csvDownload('sales-returns.csv', [
        ['Return no', 'Date', 'Type', 'Against sale', 'Customer', 'Reason type', 'Reason', 'Money back', 'Taxable / amount', 'GST reversed', 'Total', 'By'],
        ...list.map((r) => [r.number, r.date, r.gst_bill ? 'Debit note (with GST)' : 'Debit note (without GST)', r.invoice_number, r.customer_name, r.reason_label, r.reason, MODE[r.refund_mode] ?? r.refund_mode, r.taxable_amount, r2(r.cgst + r.sgst + r.igst), r.total, r.created_by ?? '']),
      ])}><Download className="h-3.5 w-3.5" /> Excel</button>}>
      <Filters {...{ q, setQ, from, setFrom, to, setTo, type, setType }} placeholder="Return no, sale, customer, reason…" />
      {list.length === 0 ? <Empty>{returns.length ? 'No debit note in these dates.' : 'No debit notes yet.'}</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1050px] text-sm">
            <thead><tr className={theadRow}>
              <th className={`${th} pl-4`}>Return</th><th className={th}>Customer / sale</th><th className={th}>Type</th><th className={th}>Reason</th><th className={th}>Money back</th>
              <th className={`${th} text-right`}>Taxable</th><th className={`${th} text-right`}>GST reversed</th><th className={`${th} text-right`}>Total</th><th className="py-2" />
            </tr></thead>
            <tbody>
              {list.map((r) => {
                const gst = !!r.gst_bill;
                return (
                  <tr key={r.id} className={`border-b-2 border-white align-top transition-colors dark:border-slate-900 ${typeRow(gst)}`}>
                    <td className={`py-2 pl-3 pr-3 ${typeBar(gst)}`}><div className="font-semibold">{r.number}</div><div className="text-xs text-slate-500 dark:text-slate-400">{dmy(r.date)} · {r.items} item{r.items === 1 ? '' : 's'}{r.damaged_qty ? ` · ${r.damaged_qty} damaged` : ''}</div></td>
                    <td className="py-2 pr-3"><div>{r.customer_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">against {r.invoice_number}</div></td>
                    <td className="py-2 pr-3"><BillTypeChip gst={gst} /><div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Debit note</div></td>
                    <td className="max-w-xs py-2 pr-3"><div className="font-medium">{r.reason_label}</div><div className="text-xs text-slate-600 dark:text-slate-400">{r.reason}</div></td>
                    <td className="py-2 pr-3">{MODE[r.refund_mode] ?? r.refund_mode}{r.created_by && <div className="text-xs text-slate-500 dark:text-slate-400">by {r.created_by}</div>}</td>
                    <td className={numc}>{money(r.taxable_amount)}</td><td className={numc}>{gst ? money(r.cgst + r.sgst + r.igst) : '–'}</td>
                    <td className={`${numc} font-semibold`}>{rupees(r.total)}</td>
                    <td className="py-2 pr-2 text-right"><button type="button" onClick={() => onView(r.id)} className={btnLine}><Printer className="h-3.5 w-3.5" /> View</button></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="border-t-2 border-slate-200 font-semibold dark:border-slate-700">
              <td className="py-2 pl-4 pr-3" colSpan={5}>{list.length} return{list.length === 1 ? '' : 's'}</td>
              <td className={numc}>{money(tot.taxable)}</td><td className={numc}>{money(tot.gst)}</td><td className={numc}>{rupees(tot.total)}</td><td />
            </tr></tfoot>
          </table>
        </div>
      )}
    </Panel>
  );
}

/** Printable debit note (goods back from a customer). */
function SalesReturnView({ id, onClose }: { id: number; onClose: () => void }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/sales-returns/${id}`).then(setR).catch((x) => setErr(x.message)); }, [id]);
  useEffect(() => { const k = (x: KeyboardEvent) => x.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const thc = 'border border-slate-300 px-1.5 py-1 text-left text-xs font-semibold';
  const tdc = 'border border-slate-300 px-1.5 py-1 text-sm';
  return createPortal(
    <div className="print-area fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 print:static print:bg-white print:p-0" onMouseDown={(x) => x.target === x.currentTarget && onClose()}>
      <div className="my-6 w-full max-w-4xl rounded-xl bg-white text-slate-900 shadow-xl print:my-0 print:shadow-none">
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <span className="text-sm text-slate-500">{r?.gst_bill ? 'Debit note (with GST)' : 'Debit note (without GST)'}</span>
          <div className="flex gap-2">
            <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"><Printer className="h-4 w-4" /> Print / Save as PDF</button>
            <button onClick={onClose} className="rounded p-1 hover:bg-slate-100" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>
        {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {r && (
          <div className="space-y-4 p-6">
            <div className="text-center"><div className="text-lg font-bold tracking-wide">{r.gst_bill ? 'DEBIT NOTE' : 'DEBIT NOTE (WITHOUT GST)'}</div><div className="text-xs text-slate-500">Against {r.gst_bill ? 'tax invoice' : 'sales bill'} {r.invoice_number} dated {dmy(r.invoice_date)}</div></div>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="rounded border border-slate-300 p-3">
                <div className="text-xs font-semibold uppercase text-slate-500">Customer</div>
                <div className="font-semibold">{r.customer_name} <span className="font-normal text-slate-500">({r.customer_code})</span></div>
                <div>{fullAddress({ address: r.customer_address, state_code: r.customer_state_code, pincode: r.customer_pincode })}</div>
                <div>Phone: {r.customer_phone}</div>
                {r.gst_bill ? <div>GSTIN: {r.customer_gstin || 'Unregistered'} · {stateName(r.customer_state_code)} ({r.customer_state_code})</div> : null}
              </div>
              <div className="grid grid-cols-[110px_1fr] content-start gap-y-0.5 rounded border border-slate-300 p-3">
                <span className="text-slate-500">Debit note no.</span><strong>{r.number}</strong>
                <span className="text-slate-500">Date</span><span>{dmy(r.date)}</span>
                <span className="text-slate-500">Reason</span><span>{r.reason_label} – {r.reason}</span>
                <span className="text-slate-500">Money back</span><span>{MODE[r.refund_mode] ?? r.refund_mode}</span>
              </div>
            </div>
            <table className="w-full border-collapse">
              <thead className="bg-slate-100"><tr>
                <th className={thc}>#</th><th className={thc}>Item</th><th className={`${thc} text-right`}>Qty</th><th className={thc}>Condition</th>
                <th className={`${thc} text-right`}>{r.gst_bill ? 'Taxable' : 'Amount'}</th>{!!r.gst_bill && <><th className={`${thc} text-right`}>GST %</th><th className={`${thc} text-right`}>GST</th></>}
              </tr></thead>
              <tbody>
                {r.lines.map((l: any, i: number) => (
                  <tr key={l.id}>
                    <td className={tdc}>{i + 1}</td>
                    <td className={tdc}><div className="font-medium">{l.description}</div><div className="text-xs text-slate-500">{l.item_code}{l.hsn_code ? ` · HSN ${l.hsn_code}` : ''}{l.batch_no ? ` · batch ${l.batch_no}` : ''}</div></td>
                    <td className={`${tdc} text-right`}>{l.qty} {l.unit}</td>
                    <td className={tdc}>{l.condition === 'GOOD' ? 'Good – back to stock' : 'Damaged'}</td>
                    <td className={`${tdc} text-right`}>{money(l.taxable)}</td>
                    {!!r.gst_bill && <><td className={`${tdc} text-right`}>{l.gst_rate}</td><td className={`${tdc} text-right`}>{money(l.cgst + l.sgst + l.igst)}</td></>}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="rounded border border-slate-300 p-3"><span className="text-xs font-semibold uppercase text-slate-500">Amount in words</span><div className="font-medium">{inWords(r.total)}</div></div>
              <table className="w-full border-collapse"><tbody>
                {[['Taxable amount', r.taxable_amount], ['CGST', r.cgst], ['SGST', r.sgst], ['IGST', r.igst], ['Round off', r.round_off]]
                  .filter(([k, v]) => v !== 0 || k === 'Taxable amount').map(([k, v]) => <tr key={k as string}><td className={tdc}>{k}</td><td className={`${tdc} text-right`}>{money(v as number)}</td></tr>)}
                <tr className="bg-slate-100"><td className={`${tdc} font-bold`}>Total</td><td className={`${tdc} text-right text-base font-bold`}>₹{money(r.total)}</td></tr>
              </tbody></table>
            </div>
            <div className="flex justify-between pt-8 text-xs text-slate-500"><span>Customer signature</span><span>Authorised signatory{r.created_by ? ` (${r.created_by})` : ''}</span></div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
