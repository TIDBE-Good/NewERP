import React, { useEffect, useState } from 'react';
import {
  ArrowRight, Boxes, CheckCircle2, Download, FileText, Pencil, Printer, ReceiptText, ShoppingBag, ShoppingCart, Landmark,
} from 'lucide-react';
import { api } from './api';

/**
 * Production module – one company, same records as the Purchase module.
 * Workflow: 1 Buying (vendor bill → receive goods) → 2 Stock → 3 Sales → 4 GST (report).
 */
export type ProdTab = 'p_buying' | 'p_stock' | 'p_sales' | 'p_gst';

export const PROD_STEPS = [
  { id: 'p_buying', label: 'Buying', sub: 'Enter the vendor’s bill, then receive the goods into the store', icon: ShoppingBag },
  { id: 'p_stock', label: 'Stock', sub: 'What is in each store right now – updated by buying and sales', icon: Boxes },
  { id: 'p_sales', label: 'Sales', sub: 'Customers and sales invoices – stock is taken out when you sell', icon: ShoppingCart },
  { id: 'p_gst', label: 'GST', sub: 'Monthly GST report – output tax, input credit and tax to pay', icon: Landmark },
] as const;

const rupees = (n: number | string | null | undefined) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const thisMonth = () => new Date().toISOString().slice(0, 7);
const monthName = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
};

/** "Next step" bar at the bottom of each tab, so the work always flows forward. */
export function NextStep({ tab, onGo, note }: { tab: ProdTab; onGo: (t: ProdTab) => void; note?: string }) {
  const i = PROD_STEPS.findIndex((s) => s.id === tab);
  const next = PROD_STEPS[i + 1];
  if (!next) return null;
  return (
    <div className="print:hidden flex flex-col items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center">
      <p className="text-sm text-slate-600 dark:text-slate-400">
        <CheckCircle2 className="mr-1.5 inline h-4 w-4 text-emerald-600 dark:text-emerald-400" />
        {note ?? 'Done here?'} Next: <strong className="text-slate-900 dark:text-slate-100">{i + 2}. {next.label}</strong> – {next.sub.toLowerCase()}.
      </p>
      <button type="button" onClick={() => onGo(next.id)}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
        Go to {next.label} <ArrowRight className="h-4 w-4" />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Buying – vendor bills (purchase entries); receiving is shown below it by App
// ---------------------------------------------------------------------------
export function BuyingBills({ entries, onNew, onView, onEdit }: {
  entries: any[];
  onNew: () => void;
  onView: (id: number) => void;
  onEdit: (id: number) => void;
}) {
  const pending = entries.filter((e) => e.receipt_status === 'PENDING');
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50 sm:px-5">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            <span className="rounded border border-slate-300 bg-white px-1.5 py-px font-mono text-[11px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">1A</span>
            Vendor bills (purchase entry)
          </h2>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">Type in the vendor’s bill – items, GST, freight. The GST on it becomes your input credit.</p>
        </div>
        <button type="button" onClick={onNew}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
          <ReceiptText className="h-4 w-4" /> New Purchase Entry
        </button>
      </header>
      <div className="p-4 sm:p-5">
        {pending.length > 0 && (
          <p className="mb-3 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200">
            {pending.length} bill{pending.length > 1 ? 's have' : ' has'} goods not received yet. Receive them in <strong>1B</strong> below so they reach the store and can be sold.
          </p>
        )}
        {entries.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            No bills yet. Press <strong>New Purchase Entry</strong> to enter the first vendor bill.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-2 pl-4 pr-3 font-semibold">Entry</th>
                  <th className="py-2 pr-3 font-semibold">Vendor / bill</th>
                  <th className="py-2 pr-3 font-semibold">Goods</th>
                  <th className="py-2 pr-3 text-right font-semibold">Net payable</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {entries.slice(0, 15).map((e) => (
                  <tr key={e.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                    <td className="py-2 pl-4 pr-3"><div className="font-semibold">{e.number}</div><div className="text-xs text-slate-500 dark:text-slate-400">{e.date}</div></td>
                    <td className="py-2 pr-3"><div>{e.vendor_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">Bill {e.invoice_no} · {e.invoice_date}</div></td>
                    <td className="py-2 pr-3">
                      {e.receipt_status === 'PENDING'
                        ? <span className="rounded border border-dashed border-indigo-400 px-1.5 py-0.5 text-xs font-medium text-indigo-800 dark:border-indigo-500 dark:text-indigo-200">To receive</span>
                        : <span className="rounded border border-slate-300 px-1.5 py-0.5 text-xs font-medium text-slate-700 dark:border-slate-600 dark:text-slate-300">In store</span>}
                    </td>
                    <td className="py-2 pr-3 text-right font-semibold tabular-nums">{rupees(e.net_payable)}</td>
                    <td className="py-2 text-right">
                      <span className="inline-flex gap-1.5">
                        <button type="button" onClick={() => onView(e.id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"><FileText className="h-3.5 w-3.5" /> View</button>
                        <button type="button" onClick={() => onEdit(e.id)} className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-xs font-semibold text-white hover:bg-indigo-700"><Pencil className="h-3.5 w-3.5" /> Edit</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {entries.length > 15 && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Showing the latest 15 of {entries.length} bills.</p>}
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 4. GST report
// ---------------------------------------------------------------------------
export function GstReport({ refreshKey }: { refreshKey: unknown }) {
  const [months, setMonths] = useState<string[]>([]);
  const [month, setMonth] = useState(thisMonth());
  const [g, setG] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<'sales' | 'purchases' | 'hsn'>('sales');

  useEffect(() => { api('/api/gst/months').then(setMonths).catch(() => {}); }, [refreshKey]);
  useEffect(() => {
    setErr(null);
    api(`/api/gst/report?month=${month}`).then(setG).catch((e) => setErr(e.message));
  }, [month, refreshKey]);

  const btn = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
  const th = 'py-2 pr-3 font-semibold';
  const num = 'py-2 pr-3 text-right tabular-nums';

  const headsRow = (label: string, h: any, strong = false) => (
    <tr className={`border-b border-slate-100 last:border-0 dark:border-slate-800 ${strong ? 'font-semibold' : ''}`}>
      <td className="py-2 pr-3">{label}</td>
      <td className={num}>{rupees(h.igst)}</td>
      <td className={num}>{rupees(h.cgst)}</td>
      <td className={num}>{rupees(h.sgst)}</td>
      <td className={num}>{rupees(h.cess)}</td>
      <td className={`${num} font-semibold`}>{rupees(h.igst + h.cgst + h.sgst + h.cess)}</td>
    </tr>
  );

  return (
    <div className="space-y-5">
      <div className="print:hidden flex flex-wrap items-end justify-between gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Month</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)}
            className="w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900">
            {(months.length ? months : [month]).map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
          </select>
        </label>
        <div className="flex gap-2">
          <a href={`/api/gst/report.csv?month=${month}`} download className={btn} title="Download as a file that opens in Excel"><Download className="h-4 w-4" /> Download Excel</a>
          <button type="button" onClick={() => window.print()} className={btn}><Printer className="h-4 w-4" /> Print / PDF</button>
        </div>
      </div>

      {err && <p className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{err}</p>}

      {g && (
        <>
          {/* Headline numbers */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Sales (taxable)" value={rupees(g.outward.taxable)} sub={`${g.outward.count} invoice${g.outward.count === 1 ? '' : 's'}`} />
            <Stat label="Output GST" value={rupees(g.outward.total_tax)} sub={g.outward.returns?.count ? `After ${g.outward.returns.count} credit note${g.outward.returns.count > 1 ? 's' : ''}` : 'Tax charged on sales'} />
            <Stat label="Input GST credit" value={rupees(g.credit.igst + g.credit.cgst + g.credit.sgst + g.credit.cess)} sub={`${g.inward.count} purchase bill${g.inward.count === 1 ? '' : 's'}${g.inward.returns?.count ? ` · less ${g.inward.returns.count} return${g.inward.returns.count > 1 ? 's' : ''}` : ''}`} />
            <Stat label="Tax to pay in cash" value={rupees(g.cash_total)} sub={g.carry_forward_total > 0 ? `${rupees(g.carry_forward_total)} credit carried forward` : 'After using input credit'} highlight={g.cash_total > 0} />
          </div>

          {/* Summary table */}
          <article className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 print:border-0 print:shadow-none">
            <header className="border-b border-slate-200 bg-slate-50 px-5 py-4 dark:border-slate-800 dark:bg-slate-800/50">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">ERP Suite · GST Report</div>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">{monthName(g.month)}</h2>
            </header>
            <div className="overflow-x-auto p-4 sm:p-5">
              <table className="w-full min-w-[620px] text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className={th}>Tax head</th><th className={`${th} text-right`}>IGST</th><th className={`${th} text-right`}>CGST</th>
                    <th className={`${th} text-right`}>SGST</th><th className={`${th} text-right`}>Cess</th><th className={`${th} text-right`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {headsRow('Output GST on sales', g.outward.returns?.count > 0 ? g.outward.gross : g.outward)}
                  {g.outward.returns?.count > 0 && headsRow(`Less: sales returns (${g.outward.returns.count} credit note${g.outward.returns.count > 1 ? 's' : ''})`, g.outward.returns)}
                  {g.outward.returns?.count > 0 && headsRow('Net output GST on sales', g.outward)}
                  {g.inward.reverse_charge.count > 0 && headsRow('Tax on reverse-charge purchases', g.inward.reverse_charge)}
                  {g.inward.returns?.count > 0 && headsRow('Input GST on purchases', g.inward)}
                  {g.inward.returns?.count > 0 && headsRow(`Less: purchase returns (${g.inward.returns.count} debit note${g.inward.returns.count > 1 ? 's' : ''})`, g.inward.returns)}
                  {headsRow(g.inward.returns?.count > 0 ? 'Net input GST credit (used against output tax)' : 'Less: input GST credit (purchases)', g.credit)}
                  {headsRow('Tax to pay in cash', g.cash, true)}
                  {headsRow('Credit carried forward to next month', g.carry_forward)}
                </tbody>
              </table>
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Credit is used in the legal order: IGST credit against IGST, then CGST, then SGST; CGST credit against CGST, then IGST; SGST credit against SGST, then IGST.
                {g.inward.reverse_charge.count > 0 && ' Tax on reverse-charge purchases is paid in cash and is also counted in your input credit.'}
                {' '}Sales are counted by invoice date; purchases by the vendor’s bill date.
              </p>

              {/* Rate-wise */}
              <div className="mt-5 grid gap-5 lg:grid-cols-2">
                <RateTable title="Sales by GST rate" rows={g.outward.by_rate} />
                <RateTable title="Purchases by GST rate" rows={g.inward.by_rate} />
              </div>
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Sales to registered customers (B2B, with GSTIN): {g.outward.b2b.count} · {rupees(g.outward.b2b.taxable)} taxable.
                Sales to unregistered customers (B2C): {g.outward.b2c.count} · {rupees(g.outward.b2c.taxable)} taxable.
                {g.non_gst_sales?.count > 0 && <> Bills without GST (not part of GST): {g.non_gst_sales.count} · {rupees(g.non_gst_sales.value)}.</>}
              </p>
            </div>
          </article>

          {/* Detail lists */}
          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="print:hidden flex gap-1 border-b border-slate-200 px-3 dark:border-slate-800">
              {([['sales', `Sales invoices (${g.sales.length})`], ['purchases', `Purchase bills (${g.purchases.length})`], ['hsn', 'HSN summary']] as const).map(([k, l]) => (
                <button key={k} type="button" onClick={() => setView(k)}
                  className={`border-b-2 px-3 py-2.5 text-sm font-medium ${view === k ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}>
                  {l}
                </button>
              ))}
            </div>
            <div className="overflow-x-auto p-4 sm:p-5">
              {view === 'sales' && (
                g.sales.length === 0 ? <Nothing>No sales invoices in {monthName(g.month)}.</Nothing> : (
                  <table className="w-full min-w-[760px] text-sm">
                    <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className={th}>Date</th><th className={th}>Invoice</th><th className={th}>Customer</th><th className={th}>Type</th>
                      <th className={`${th} text-right`}>Taxable</th><th className={`${th} text-right`}>IGST</th><th className={`${th} text-right`}>CGST</th><th className={`${th} text-right`}>SGST</th><th className={`${th} text-right`}>Invoice value</th>
                    </tr></thead>
                    <tbody>
                      {g.sales.map((s: any) => (
                        <tr key={s.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                          <td className="py-2 pr-3">{s.date}</td><td className="py-2 pr-3 font-semibold">{s.number}</td>
                          <td className="py-2 pr-3">{s.party}{s.gstin && <div className="text-xs text-slate-500 dark:text-slate-400">{s.gstin}</div>}</td>
                          <td className="py-2 pr-3">{s.kind}</td>
                          <td className={num}>{rupees(s.taxable_amount)}</td><td className={num}>{rupees(s.igst)}</td><td className={num}>{rupees(s.cgst)}</td><td className={num}>{rupees(s.sgst)}</td><td className={`${num} font-semibold`}>{rupees(s.invoice_value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              )}
              {view === 'purchases' && (
                g.purchases.length === 0 ? <Nothing>No purchase bills dated in {monthName(g.month)}.</Nothing> : (
                  <table className="w-full min-w-[760px] text-sm">
                    <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className={th}>Bill date</th><th className={th}>Entry / bill</th><th className={th}>Vendor</th>
                      <th className={`${th} text-right`}>Taxable</th><th className={`${th} text-right`}>IGST</th><th className={`${th} text-right`}>CGST</th><th className={`${th} text-right`}>SGST</th><th className={`${th} text-right`}>Invoice value</th>
                    </tr></thead>
                    <tbody>
                      {g.purchases.map((p: any) => (
                        <tr key={p.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                          <td className="py-2 pr-3">{p.date}</td>
                          <td className="py-2 pr-3"><span className="font-semibold">{p.number}</span><div className="text-xs text-slate-500 dark:text-slate-400">Bill {p.invoice_no}{p.reverse_charge ? ' · Reverse charge' : ''}</div></td>
                          <td className="py-2 pr-3">{p.party}{p.gstin && <div className="text-xs text-slate-500 dark:text-slate-400">{p.gstin}</div>}</td>
                          <td className={num}>{rupees(p.taxable_amount)}</td><td className={num}>{rupees(p.igst)}</td><td className={num}>{rupees(p.cgst)}</td><td className={num}>{rupees(p.sgst)}</td><td className={`${num} font-semibold`}>{rupees(p.invoice_value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              )}
              {view === 'hsn' && (
                g.outward.by_hsn.length === 0 ? <Nothing>No sales in {monthName(g.month)}.</Nothing> : (
                  <table className="w-full min-w-[700px] text-sm">
                    <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className={th}>HSN</th><th className={th}>Product</th><th className={`${th} text-right`}>GST %</th><th className={`${th} text-right`}>Qty</th>
                      <th className={`${th} text-right`}>Taxable</th><th className={`${th} text-right`}>IGST</th><th className={`${th} text-right`}>CGST</th><th className={`${th} text-right`}>SGST</th>
                    </tr></thead>
                    <tbody>
                      {g.outward.by_hsn.map((h: any, i: number) => (
                        <tr key={i} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                          <td className="py-2 pr-3 font-mono">{h.hsn}</td><td className="py-2 pr-3">{h.product}</td><td className={num}>{h.gst_rate}%</td><td className={num}>{h.qty} {h.unit}</td>
                          <td className={num}>{rupees(h.taxable)}</td><td className={num}>{rupees(h.igst)}</td><td className={num}>{rupees(h.cgst)}</td><td className={num}>{rupees(h.sgst)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub, highlight }: { label: string; value: string; sub?: string; highlight?: boolean }) {
  return (
    <div className={`rounded-lg border px-4 py-3 shadow-sm ${highlight ? 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40' : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'}`}>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums tracking-tight text-slate-900 dark:text-slate-100">{value}</div>
      {sub && <div className="text-xs text-slate-500 dark:text-slate-400">{sub}</div>}
    </div>
  );
}

function RateTable({ title, rows }: { title: string; rows: any[] }) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{title}</h3>
      {rows.length === 0 ? <Nothing>Nothing this month.</Nothing> : (
        <table className="w-full text-sm">
          <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <th className="py-1.5 pr-3 font-semibold">Rate</th><th className="py-1.5 pr-3 text-right font-semibold">Taxable</th><th className="py-1.5 pr-3 text-right font-semibold">Tax</th>
          </tr></thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.gst_rate} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                <td className="py-1.5 pr-3">{x.gst_rate}%</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{rupees(x.taxable)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{rupees(x.igst + x.cgst + x.sgst)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Nothing({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">{children}</p>;
}
