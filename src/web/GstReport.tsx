import React, { useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { api, withAuth } from './api';
import { KeyboardSelect } from './KeyboardSelect';

/** Monthly GST report – output tax (sales), input tax credit (purchases), set-off and tax to pay. */
const rupees = (n: number | string | null | undefined) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const thisMonth = () => new Date().toISOString().slice(0, 7);
const monthName = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
};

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
      <td className={`${num} font-semibold`}>{rupees(h.igst + h.cgst + h.sgst)}</td>
    </tr>
  );

  return (
    <div className="space-y-5">
      <div className="print:hidden flex flex-wrap items-end justify-between gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Month</span>
          <KeyboardSelect
            className="w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900"
            ariaLabel="Month"
            placeholder="Select month…"
            value={month}
            onChange={setMonth}
            options={(months.length ? months : [month]).map((m) => ({ value: m, label: monthName(m) }))}
          />
        </label>
        <div className="flex gap-2">
          <a href={withAuth(`/api/gst/report.csv?month=${month}`)} download className={btn} title="Download as a file that opens in Excel"><Download className="h-4 w-4" /> Download Excel</a>
          <button type="button" onClick={() => window.print()} className={btn}><Printer className="h-4 w-4" /> Print / PDF</button>
        </div>
      </div>

      {err && <p className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{err}</p>}

      {g && (
        <>
          {/* Headline numbers */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Sales (taxable)" value={rupees(g.outward.taxable)} sub={`${g.outward.count} invoice${g.outward.count === 1 ? '' : 's'}`} />
            <Stat label="Output GST" value={rupees(g.outward.total_tax)} sub={g.outward.returns?.count ? `After ${g.outward.returns.count} debit note${g.outward.returns.count > 1 ? 's' : ''}` : 'Tax charged on sales'} />
            <Stat label="Input GST credit" value={rupees(g.credit.igst + g.credit.cgst + g.credit.sgst)} sub={`${g.inward.count} purchase bill${g.inward.count === 1 ? '' : 's'}${g.inward.returns?.count ? ` · less ${g.inward.returns.count} return${g.inward.returns.count > 1 ? 's' : ''}` : ''}`} />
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
                    <th className={`${th} text-right`}>SGST</th><th className={`${th} text-right`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {headsRow('Output GST on sales', g.outward.returns?.count > 0 ? g.outward.gross : g.outward)}
                  {g.outward.returns?.count > 0 && headsRow(`Less: debit notes – goods back from customers (${g.outward.returns.count})`, g.outward.returns)}
                  {g.outward.returns?.count > 0 && headsRow('Net output GST on sales', g.outward)}
                  {g.inward.reverse_charge.count > 0 && headsRow('Tax on reverse-charge purchases', g.inward.reverse_charge)}
                  {g.inward.returns?.count > 0 && headsRow('Input GST on purchases', g.inward)}
                  {g.inward.returns?.count > 0 && headsRow(`Less: credit notes – goods returned (${g.inward.returns.count})`, g.inward.returns)}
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
