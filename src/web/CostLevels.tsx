import React, { useEffect, useState } from 'react';
import { api } from './api';

const rupees = (n: number | string | null | undefined) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// ---------------------------------------------------------------------------
// Cost tiers – cool colours = cheaper, warm colour = costlier (no red / green)
// ---------------------------------------------------------------------------
export type CostTier = 'BEST' | 'BETTER' | 'AVERAGE' | 'HIGH';
/**
 * row    – tint for the WHOLE table row (light + dark), with a matching hover
 * accent – thick bar on the row's left edge (put on the first cell)
 */
export const COST_TIERS: { id: CostTier; label: string; rule: string; chip: string; dot: string; row: string; accent: string }[] = [
  {
    id: 'BEST', label: 'Best cost', rule: 'Lowest rate paid (within 2%)',
    chip: 'bg-blue-600 text-white dark:bg-blue-500', dot: 'bg-blue-600 dark:bg-blue-400',
    row: 'bg-blue-50 hover:bg-blue-100/70 dark:bg-blue-900/30 dark:hover:bg-blue-900/45',
    accent: 'border-l-4 border-l-blue-600 dark:border-l-blue-400',
  },
  {
    id: 'BETTER', label: 'Better cost', rule: 'Up to 10% above the best',
    chip: 'bg-sky-100 text-sky-900 ring-1 ring-inset ring-sky-300 dark:bg-sky-950/70 dark:text-sky-200 dark:ring-sky-700', dot: 'bg-sky-400',
    row: 'bg-sky-50 hover:bg-sky-100/70 dark:bg-sky-900/25 dark:hover:bg-sky-900/40',
    accent: 'border-l-4 border-l-sky-400',
  },
  {
    id: 'AVERAGE', label: 'Average cost', rule: '10–25% above the best',
    chip: 'bg-slate-100 text-slate-700 ring-1 ring-inset ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-600', dot: 'bg-slate-400',
    row: 'bg-slate-100/70 hover:bg-slate-100 dark:bg-slate-700/30 dark:hover:bg-slate-700/45',
    accent: 'border-l-4 border-l-slate-400',
  },
  {
    id: 'HIGH', label: 'High cost', rule: 'More than 25% above the best',
    chip: 'bg-amber-100 text-amber-900 ring-1 ring-inset ring-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:ring-amber-700', dot: 'bg-amber-500',
    row: 'bg-amber-50 hover:bg-amber-100/70 dark:bg-amber-900/25 dark:hover:bg-amber-900/40',
    accent: 'border-l-4 border-l-amber-500',
  },
];
export const tierOf = (t?: string) => COST_TIERS.find((x) => x.id === t) ?? COST_TIERS[2];

export function CostChip({ tier, children, title }: { tier?: string; children?: React.ReactNode; title?: string }) {
  const t = tierOf(tier);
  return (
    <span title={title ?? t.rule} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${t.chip}`}>
      {children ?? t.label}
    </span>
  );
}

/** Loads the product cost comparison; pass null to skip loading. */
export function useProductCosts(refreshKey: unknown | null) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    if (refreshKey === null) return;
    api('/api/product-costs').then(setData).catch(() => setData(null));
  }, [refreshKey]);
  return data;
}

/** Product cost comparison: legend + one row per product, expandable to every purchase. */
export function ProductCostCompare({ costs, code = '1C' }: { costs: any; code?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const [filter, setFilter] = useState<CostTier | ''>('');
  if (!costs) return null;
  const list = (costs.products as any[]).filter((p) => !filter || p.last_tier === filter);
  const thc = 'py-2 pr-3 font-semibold';
  const numc = 'py-2 pr-3 text-right tabular-nums';

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50 sm:px-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          <span className="rounded border border-slate-300 bg-white px-1.5 py-px font-mono text-[11px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">{code}</span>
          Product buying cost
        </h2>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
          Every purchase rate (after discount, before GST) compared with the lowest rate ever paid for that product.
        </p>
      </header>

      <div className="space-y-4 p-4 sm:p-5">
        {/* Legend – also a filter */}
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" role="group" aria-label="Cost levels">
          {COST_TIERS.map((t) => {
            const active = filter === t.id;
            return (
              <button key={t.id} type="button" onClick={() => setFilter(active ? '' : t.id)} aria-pressed={active}
                className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${t.row} ${t.accent} ${active ? 'border-indigo-500 ring-2 ring-indigo-500 dark:border-indigo-400 dark:ring-indigo-400' : 'border-slate-200 dark:border-slate-800'}`}>
                <span className={`h-3.5 w-3.5 shrink-0 rounded-full ${t.dot}`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">{t.label}</span>
                  <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{t.rule}</span>
                </span>
                <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{costs.counts[t.id]}</span>
              </button>
            );
          })}
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          The numbers count products by their <strong>latest</strong> purchase. Click a level to show only those products.
          {costs.extra_paid > 0 && <> Paid above the best rates so far: <strong className="text-slate-800 dark:text-slate-200">{rupees(costs.extra_paid)}</strong>.</>}
        </p>

        {list.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {costs.products.length === 0 ? 'No purchases yet. Enter a vendor bill to start comparing costs.' : 'No product at this cost level.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className={`${thc} pl-4`}>Product</th>
                  <th className={thc}>Latest buy</th>
                  <th className={`${thc} text-right`}>Best rate</th>
                  <th className={`${thc} text-right`}>Average</th>
                  <th className={`${thc} text-right`}>Highest</th>
                  <th className={`${thc} w-48`}>Rate range</th>
                  <th className={`${thc} text-right`}>Paid above best</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {list.map((p) => {
                  const span = p.high_rate - p.best_rate;
                  const isOpen = open === p.product_id;
                  return (
                    <React.Fragment key={p.product_id}>
                      <tr className={`border-b-2 border-white align-middle transition-colors dark:border-slate-900 ${tierOf(p.last_tier).row}`}>
                        <td className={`py-2.5 pl-3 pr-3 ${tierOf(p.last_tier).accent}`}>
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">{p.sku} · {p.purchases_count} purchase{p.purchases_count === 1 ? '' : 's'} · {p.total_qty} {p.unit}</div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="flex items-center gap-2">
                            <CostChip tier={p.last_tier} />
                            <span className="font-semibold tabular-nums">{rupees(p.last_rate)}</span>
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{p.last_vendor} · {p.last_date}</div>
                        </td>
                        <td className={numc}>
                          <div className="font-semibold text-blue-700 dark:text-blue-300">{rupees(p.best_rate)}</div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">{p.best_vendor}</div>
                        </td>
                        <td className={numc}><CostChip tier={p.avg_tier} title="Average rate paid (by quantity)">{rupees(p.avg_rate)}</CostChip></td>
                        <td className={numc}>{rupees(p.high_rate)}</td>
                        <td className="py-2.5 pr-3">
                          {/* Track from best (left) to highest (right); one dot per purchase */}
                          <div className="relative h-3 rounded-full bg-gradient-to-r from-blue-200 via-slate-200 to-amber-200 dark:from-blue-900 dark:via-slate-700 dark:to-amber-900">
                            {p.purchases.map((x: any) => (
                              <span key={x.line_id} title={`${x.entry_number} · ${x.vendor_name} · ${rupees(x.rate)} (${tierOf(x.tier).label})`}
                                className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white dark:border-slate-900 ${tierOf(x.tier).dot}`}
                                style={{ left: `${span > 0 ? ((x.rate - p.best_rate) / span) * 100 : 0}%` }} />
                            ))}
                          </div>
                          <div className="mt-1 flex justify-between text-[10px] text-slate-500 dark:text-slate-400"><span>Best</span><span>{span > 0 ? `+${Math.round((span / p.best_rate) * 100)}%` : 'one price'}</span></div>
                        </td>
                        <td className={`${numc} ${p.extra_paid > 0 ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-slate-400'}`}>{p.extra_paid > 0 ? rupees(p.extra_paid) : '–'}</td>
                        <td className="py-2.5 text-right">
                          <button type="button" onClick={() => setOpen(isOpen ? null : p.product_id)} aria-expanded={isOpen}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
                            {isOpen ? 'Hide' : 'Details'}
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className={`border-b-2 border-white dark:border-slate-900 ${tierOf(p.last_tier).row}`}>
                          <td colSpan={8} className={`px-3 py-3 ${tierOf(p.last_tier).accent}`}>
                            <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
                              <div>
                                <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Every purchase</h4>
                                <table className="w-full text-sm">
                                  <thead><tr className="text-left text-xs text-slate-500 dark:text-slate-400">
                                    <th className="py-1 pr-3 font-semibold">Date</th><th className="py-1 pr-3 font-semibold">Bill</th><th className="py-1 pr-3 font-semibold">Supplier</th>
                                    <th className="py-1 pr-3 text-right font-semibold">Qty</th><th className="py-1 pr-3 text-right font-semibold">Rate</th>
                                    <th className="py-1 pr-3 font-semibold">Cost level</th><th className="py-1 pr-3 text-right font-semibold">Above best</th>
                                  </tr></thead>
                                  <tbody>
                                    {p.purchases.map((x: any) => (
                                      <tr key={x.line_id} className={`border-t-2 border-white dark:border-slate-900 ${tierOf(x.tier).row}`}>
                                        <td className={`py-1.5 pl-2 pr-3 ${tierOf(x.tier).accent}`}>{x.date}</td>
                                        <td className="py-1.5 pr-3">{x.entry_number}<span className="text-xs text-slate-500 dark:text-slate-400"> · {x.invoice_no}</span></td>
                                        <td className="py-1.5 pr-3">{x.vendor_name}</td>
                                        <td className="py-1.5 pr-3 text-right tabular-nums">{x.qty} {x.unit}</td>
                                        <td className="py-1.5 pr-3 text-right font-semibold tabular-nums">{rupees(x.rate)}</td>
                                        <td className="py-1.5 pr-3"><CostChip tier={x.tier} /></td>
                                        <td className="py-1.5 pr-3 text-right tabular-nums">{x.above_best_pct > 0 ? `+${x.above_best_pct}% (${rupees(x.extra_paid)})` : '—'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              <div>
                                <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Suppliers – cheapest first</h4>
                                <ol className="space-y-1.5">
                                  {p.vendors.map((v: any, i: number) => (
                                    <li key={v.vendor_id} className={`flex items-center justify-between gap-2 rounded-md border border-slate-200 px-2.5 py-1.5 dark:border-slate-700 ${tierOf(v.tier).row} ${tierOf(v.tier).accent}`}>
                                      <span className="min-w-0"><span className="mr-1.5 text-xs font-semibold text-slate-400">{i + 1}.</span><span className="font-medium">{v.vendor_name}</span>
                                        <span className="block text-xs text-slate-500 dark:text-slate-400">{v.purchases} purchase{v.purchases === 1 ? '' : 's'} · avg {rupees(v.avg_rate)}</span></span>
                                      <CostChip tier={v.tier} />
                                    </li>
                                  ))}
                                </ol>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
