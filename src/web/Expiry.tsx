import React, { useEffect, useState } from 'react';
import { CalendarClock, Search } from 'lucide-react';
import { api } from './api';

/**
 * Shortest expiry – stock that expires soonest first (from the purchase bills' batch + expiry).
 * Colours (no red / green): Expired = purple · within 30 days = amber · within 90 days = slate · safe = blue.
 */
export type ExpiryLevel = 'EXPIRED' | 'NEAR' | 'SOON' | 'SAFE';
export const EXPIRY_LEVELS: { id: ExpiryLevel; label: string; rule: string; chip: string; dot: string; row: string; accent: string }[] = [
  {
    id: 'EXPIRED', label: 'Expired', rule: 'Expiry date reached – cannot be sold',
    chip: 'bg-purple-700 text-white dark:bg-purple-500', dot: 'bg-purple-600',
    row: 'bg-purple-50 hover:bg-purple-100/70 dark:bg-purple-900/30 dark:hover:bg-purple-900/45',
    accent: 'border-l-4 border-l-purple-600 dark:border-l-purple-400',
  },
  {
    id: 'NEAR', label: 'Within 30 days', rule: 'Use or sell these first',
    chip: 'bg-amber-100 text-amber-900 ring-1 ring-inset ring-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:ring-amber-700', dot: 'bg-amber-500',
    row: 'bg-amber-50 hover:bg-amber-100/70 dark:bg-amber-900/25 dark:hover:bg-amber-900/40',
    accent: 'border-l-4 border-l-amber-500',
  },
  {
    id: 'SOON', label: 'Within 90 days', rule: 'Plan to use within 3 months',
    chip: 'bg-slate-100 text-slate-700 ring-1 ring-inset ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-600', dot: 'bg-slate-400',
    row: 'bg-slate-100/70 hover:bg-slate-100 dark:bg-slate-700/30 dark:hover:bg-slate-700/45',
    accent: 'border-l-4 border-l-slate-400',
  },
  {
    id: 'SAFE', label: 'Safe', rule: 'More than 90 days left',
    chip: 'bg-blue-600 text-white dark:bg-blue-500', dot: 'bg-blue-600',
    row: 'bg-blue-50 hover:bg-blue-100/70 dark:bg-blue-900/30 dark:hover:bg-blue-900/45',
    accent: 'border-l-4 border-l-blue-600 dark:border-l-blue-400',
  },
];
export const levelOf = (l?: string) => EXPIRY_LEVELS.find((x) => x.id === l) ?? EXPIRY_LEVELS[3];
export const dmy = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('-') : '');
const qtyFmt = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
export const daysText = (d: number) => (d < 0 ? `expired ${-d} day${d === -1 ? '' : 's'} ago` : d === 0 ? 'expires today' : `${d} day${d === 1 ? '' : 's'} left`);

export function ExpiryChip({ level, children, title }: { level?: string; children?: React.ReactNode; title?: string }) {
  const l = levelOf(level);
  return <span title={title ?? l.rule} className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${l.chip}`}>{children ?? l.label}</span>;
}

/** Loads /api/stock/expiry; pass null to skip. */
export function useExpiry(refreshKey: unknown | null) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    if (refreshKey === null) return;
    api('/api/stock/expiry').then(setData).catch(() => setData(null));
  }, [refreshKey]);
  return data;
}

/** Purchase › Buying › Shortest Expiry: every product in stock, soonest expiry first, expandable to all its batches. */
export function ShortestExpiry({ refreshKey, code = '1F' }: { refreshKey?: unknown; code?: string }) {
  const data = useExpiry(refreshKey ?? 0);
  const [filter, setFilter] = useState<ExpiryLevel | ''>('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const list = ((data?.products ?? []) as any[]).filter((p) =>
    (!filter || p.shortest.level === filter) && (!q.trim() || `${p.sku} ${p.name}`.toLowerCase().includes(q.trim().toLowerCase())));

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50 sm:px-5">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            <span className="rounded border border-slate-300 bg-white px-1.5 py-px font-mono text-[11px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">{code}</span>
            Shortest expiry
          </h2>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">Products in stock, the one that expires soonest first – from the batch and expiry typed on each purchase bill.</p>
        </div>
        <label className="relative">
          <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item code or name"
            className="w-56 rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950" />
        </label>
      </header>

      <div className="space-y-4 p-4 sm:p-5">
        {!data && <p className="text-sm text-slate-500">Loading…</p>}
        {data && (
          <>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" role="group" aria-label="Expiry levels">
              {EXPIRY_LEVELS.map((l) => {
                const active = filter === l.id;
                return (
                  <button key={l.id} type="button" onClick={() => setFilter(active ? '' : l.id)} aria-pressed={active}
                    className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${l.row} ${l.accent} ${active ? 'border-indigo-500 ring-2 ring-indigo-500 dark:border-indigo-400 dark:ring-indigo-400' : 'border-slate-200 dark:border-slate-800'}`}>
                    <span className={`h-3.5 w-3.5 shrink-0 rounded-full ${l.dot}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">{l.label}</span>
                      <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{l.rule}</span>
                    </span>
                    <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{data.counts[l.id]}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Counted by each product’s shortest expiry. Click a level to show only those products. Items bought without an expiry date are not listed.</p>

            {list.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
                {data.products.length === 0 ? 'No stock with an expiry date yet. Type the Expiry on the purchase bill lines to track it here.' : 'No product matches.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className="py-2 pl-4 pr-3 font-semibold">Product</th>
                      <th className="py-2 pr-3 font-semibold">Shortest expiry</th>
                      <th className="py-2 pr-3 font-semibold">Batch</th>
                      <th className="py-2 pr-3 text-right font-semibold">Qty in that batch</th>
                      <th className="py-2 pr-3 font-semibold">Bought from</th>
                      <th className="py-2 pr-3 text-right font-semibold">All batches</th>
                      <th className="py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((p) => {
                      const s = p.shortest;
                      const l = levelOf(s.level);
                      const isOpen = open === p.product_id;
                      return (
                        <React.Fragment key={p.product_id}>
                          <tr className={`border-b-2 border-white align-middle transition-colors dark:border-slate-900 ${l.row}`}>
                            <td className={`py-2.5 pl-3 pr-3 ${l.accent}`}>
                              <div className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                              <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{p.sku}</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="flex items-center gap-2"><ExpiryChip level={s.level} /><span className="font-semibold tabular-nums">{dmy(s.expiry_date)}</span></div>
                              <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{daysText(s.days_left)}</div>
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-xs">{s.batch_no || 'No batch'}</td>
                            <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{qtyFmt(s.qty_left)} {p.unit}</td>
                            <td className="py-2.5 pr-3"><div>{s.vendor_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{s.entry_number} · {dmy(s.bill_date)}</div></td>
                            <td className="py-2.5 pr-3 text-right tabular-nums">{p.batches.length} · {qtyFmt(p.qty_with_expiry)} {p.unit}</td>
                            <td className="py-2.5 pr-2 text-right">
                              {p.batches.length > 1 && (
                                <button type="button" onClick={() => setOpen(isOpen ? null : p.product_id)} aria-expanded={isOpen}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-white/60 dark:border-slate-700 dark:hover:bg-slate-800">
                                  {isOpen ? 'Hide' : 'Batches'}
                                </button>
                              )}
                            </td>
                          </tr>
                          {isOpen && p.batches.map((b: any, i: number) => (
                            <tr key={`${p.product_id}-${b.batch_no}-${i}`} className={`border-b-2 border-white text-xs dark:border-slate-900 ${levelOf(b.level).row}`}>
                              <td className={`py-1.5 pl-8 pr-3 ${levelOf(b.level).accent}`}>{i + 1}.</td>
                              <td className="py-1.5 pr-3"><span className="flex items-center gap-2"><ExpiryChip level={b.level} />{dmy(b.expiry_date)} · {daysText(b.days_left)}</span></td>
                              <td className="py-1.5 pr-3 font-mono">{b.batch_no || 'No batch'}</td>
                              <td className="py-1.5 pr-3 text-right tabular-nums">{qtyFmt(b.qty_left)} {p.unit}</td>
                              <td className="py-1.5 pr-3" colSpan={3}>{b.vendor_name} · {b.entry_number}</td>
                            </tr>
                          ))}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** Small line under a product on the Purchase Bill form: the shortest expiry of that product already in stock. */
export function ExpiryHint({ info, unit }: { info?: any; unit?: string }) {
  if (!info) return null;
  const s = info.shortest;
  return (
    <div className={`mt-0.5 flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] leading-tight ${levelOf(s.level).row}`}
      title={`${info.batches.length} batch${info.batches.length === 1 ? '' : 'es'} in stock with an expiry date`}>
      <CalendarClock className="h-3 w-3 shrink-0 text-slate-500" />
      <span className="truncate text-slate-700 dark:text-slate-300">
        In stock: shortest exp <strong>{dmy(s.expiry_date)}</strong> ({daysText(s.days_left)}) · {s.batch_no ? `batch ${s.batch_no}` : 'no batch'} · {qtyFmt(s.qty_left)} {unit ?? ''}
      </span>
    </div>
  );
}
