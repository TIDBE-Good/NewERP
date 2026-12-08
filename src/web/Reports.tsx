import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Printer, Radio, Search } from 'lucide-react';
import { api } from './api';

const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const rupees = (n: number | null | undefined) =>
  n == null ? '' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const longDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const sectionName = (s: string) => s.replace(/^\S+\s/, ''); // "1B Quotations" → "Quotations"
const sectionCode = (s: string) => (/^(\d+[A-Z]?)\s/.exec(s)?.[1] ?? '');
const LIVE_EVERY_MS = 5000;

type Report = {
  date: string; generated_at: string; total: number; last_id: number; people: string[];
  sections: Array<{ section: string; count: number; amount: number }>;
  rows: Array<{ sno: number; id: number; time: string; section: string; action: string; reference: string; details: string; amount: number | null; done_by: string }>;
};

/** 5 – Daily work report: everything done in the ERP on one day, by section. Updates live; download as Excel or print / PDF. */
export function DailyReport() {
  const [date, setDate] = useState(todayLocal());
  const [rep, setRep] = useState<Report | null>(null);
  const [days, setDays] = useState<Array<{ date: string; count: number }>>([]);
  const [live, setLive] = useState(true);
  const [section, setSection] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const lastId = useRef(0);

  const isToday = date === todayLocal();

  const load = useCallback(async (markNew = false) => {
    try {
      const r: Report = await api(`/api/reports/daily?date=${date}`);
      if (markNew && lastId.current && r.last_id > lastId.current) {
        const ids = new Set(r.rows.filter((x) => x.id > lastId.current).map((x) => x.id));
        setFresh(ids);
        setTimeout(() => setFresh(new Set()), 4000);
      }
      lastId.current = r.last_id;
      setRep(r);
      setErr(null);
      setUpdatedAt(new Date());
    } catch (e: any) {
      setErr(e.message);
    }
  }, [date]);

  useEffect(() => { lastId.current = 0; setRep(null); load(); api('/api/reports/days').then(setDays).catch(() => {}); }, [load]);

  // Live update: re-read the day every few seconds while looking at today
  useEffect(() => {
    if (!live || !isToday) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(true); }, LIVE_EVERY_MS);
    return () => clearInterval(t);
  }, [live, isToday, load]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (rep?.rows ?? []).filter((r) =>
      (!section || r.section === section) &&
      (!needle || [r.action, r.reference, r.details, r.done_by, r.section].some((v) => v.toLowerCase().includes(needle))),
    );
  }, [rep, section, q]);
  const grouped = useMemo(() => {
    const m = new Map<string, typeof rows>();
    for (const r of rows) m.set(r.section, [...(m.get(r.section) ?? []), r]);
    const order = rep?.sections.map((s) => s.section) ?? [];
    return [...m.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  }, [rows, rep]);
  const totalAmount = rep?.sections.reduce((a, s) => a + s.amount, 0) ?? 0;

  const ctl = 'rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900';
  const btn = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800';

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm print:hidden lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Day</span>
            <input type="date" className={ctl} value={date} max={todayLocal()} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </label>
          {!isToday && <button type="button" onClick={() => setDate(todayLocal())} className={btn}>Today</button>}
          {days.length > 0 && (
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Days with work</span>
              <select className={ctl} value={days.some((d) => d.date === date) ? date : ''} onChange={(e) => e.target.value && setDate(e.target.value)}>
                <option value="">Choose…</option>
                {days.map((d) => <option key={d.date} value={d.date}>{d.date} ({d.count})</option>)}
              </select>
            </label>
          )}
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Section</span>
            <select className={ctl} value={section} onChange={(e) => setSection(e.target.value)}>
              <option value="">All sections</option>
              {rep?.sections.map((s) => <option key={s.section} value={s.section}>{sectionCode(s.section)} {sectionName(s.section)} ({s.count})</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Search</span>
            <span className="relative block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
              <input className={`${ctl} w-56 pl-8`} placeholder="Number, vendor, person…" value={q} onChange={(e) => setQ(e.target.value)} />
            </span>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isToday ? (
            <button type="button" onClick={() => setLive(!live)} aria-pressed={live}
              title={live ? 'Updates every 5 seconds – click to pause' : 'Paused – click to update live'}
              className={`inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium ${live ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200' : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'}`}>
              <span className="relative flex h-2.5 w-2.5">
                {live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />}
                <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${live ? 'bg-emerald-600' : 'bg-slate-400'}`} />
              </span>
              {live ? 'Live' : 'Paused'}
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400"><Radio className="h-4 w-4" /> Past day – not live</span>
          )}
          <a href={`/api/reports/daily.csv?date=${date}`} download className={btn} title="Download this day as a file that opens in Excel">
            <Download className="h-4 w-4" /> Download Excel
          </a>
          <button type="button" onClick={() => window.print()} className={btn} title="Print, or choose “Save as PDF” in the print window">
            <Printer className="h-4 w-4" /> Print / PDF
          </button>
        </div>
      </div>

      {err && <p className="rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-200">{err}</p>}

      {/* Report */}
      <article className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm print:border-0 print:shadow-none">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-5 py-4">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">ERP Suite · Daily Work Report</div>
            <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">{longDate(date)}</h2>
          </div>
          <div className="text-right text-xs text-slate-500 dark:text-slate-400">
            {rep && <>Generated {rep.generated_at}<br /></>}
            {isToday && live && updatedAt && <span className="print:hidden">Live · updated {updatedAt.toLocaleTimeString('en-IN')}</span>}
          </div>
        </header>

        {/* Totals */}
        <div className="grid grid-cols-2 divide-x divide-slate-200 dark:divide-slate-800 border-b border-slate-200 dark:border-slate-800 sm:grid-cols-4">
          {[
            ['Activities', String(rep?.total ?? '–')],
            ['Sections worked on', String(rep?.sections.length ?? '–')],
            ['People', rep ? (rep.people.length ? rep.people.join(', ') : '–') : '–'],
            ['Value of documents', rep ? rupees(totalAmount) || '₹0.00' : '–'],
          ].map(([k, v]) => (
            <div key={k} className="px-5 py-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{k}</div>
              <div className="mt-0.5 truncate text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100" title={v}>{v}</div>
            </div>
          ))}
        </div>

        {/* Section summary */}
        {rep && rep.sections.length > 0 && (
          <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4">
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Summary by section</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[420px] text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-1.5 pr-3 font-semibold">Section</th>
                    <th className="py-1.5 pr-3 text-right font-semibold">Activities</th>
                    <th className="py-1.5 text-right font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {rep.sections.map((s) => (
                    <tr key={s.section} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="py-1.5 pr-3">
                        <button type="button" onClick={() => setSection(section === s.section ? '' : s.section)} className="text-left hover:underline print:no-underline">
                          <span className="mr-1.5 rounded border border-slate-300 dark:border-slate-700 px-1 font-mono text-[11px] text-slate-600 dark:text-slate-400">{sectionCode(s.section)}</span>
                          {sectionName(s.section)}
                        </button>
                      </td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{s.count}</td>
                      <td className="py-1.5 text-right tabular-nums">{s.amount ? rupees(s.amount) : '–'}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className="py-1.5 pr-3">Total</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{rep.total}</td>
                    <td className="py-1.5 text-right tabular-nums">{rupees(totalAmount)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Activities, one table per section */}
        <div className="space-y-6 px-5 py-4">
          {!rep && !err && <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">Loading…</p>}
          {rep && rows.length === 0 && (
            <p className="rounded-md border border-dashed border-slate-300 dark:border-slate-700 px-3 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
              {rep.total === 0 ? (isToday ? 'Nothing done yet today. Work done anywhere in the ERP will appear here automatically.' : 'No work was recorded on this day.') : 'Nothing matches the filter.'}
            </p>
          )}
          {grouped.map(([sec, items]) => (
            <section key={sec} className="break-inside-avoid">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <span className="rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-400">{sectionCode(sec)}</span>
                {sectionName(sec)}
                <span className="font-normal text-slate-500 dark:text-slate-400">· {items.length} {items.length === 1 ? 'activity' : 'activities'}</span>
              </h3>
              <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
                <table className="w-full min-w-[760px] text-sm">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/50 text-left text-xs text-slate-500 dark:text-slate-400">
                      <th className="w-10 px-3 py-2 font-semibold">#</th>
                      <th className="w-20 px-3 py-2 font-semibold">Time</th>
                      <th className="px-3 py-2 font-semibold">Action</th>
                      <th className="px-3 py-2 font-semibold">Reference</th>
                      <th className="px-3 py-2 font-semibold">Details</th>
                      <th className="w-28 px-3 py-2 text-right font-semibold">Amount</th>
                      <th className="w-28 px-3 py-2 font-semibold">Done by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((r) => (
                      <tr key={r.id} className={`border-t border-slate-100 dark:border-slate-800 align-top transition-colors ${fresh.has(r.id) ? 'bg-amber-50 dark:bg-amber-950/40' : ''}`}>
                        <td className="px-3 py-2 text-slate-500 dark:text-slate-400 tabular-nums">{r.sno}</td>
                        <td className="px-3 py-2 tabular-nums text-slate-600 dark:text-slate-400">{r.time.slice(0, 5)}</td>
                        <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{r.action}{fresh.has(r.id) && <span className="ml-1.5 rounded bg-amber-100 dark:bg-amber-900/40 px-1 text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-200 print:hidden">New</span>}</td>
                        <td className="px-3 py-2 text-slate-700 dark:text-slate-300">{r.reference}</td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{r.details}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{rupees(r.amount)}</td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{r.done_by || '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
        <footer className="border-t border-slate-200 dark:border-slate-800 px-5 py-3 text-xs text-slate-500 dark:text-slate-400">
          Amount is counted once, when a document is created or issued (quotation, purchase order, purchase bill, debit note).
          “Done by” is the name typed in the app; work recorded before this report was added has no name.
        </footer>
      </article>
    </div>
  );
}
