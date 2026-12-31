import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileBarChart, Printer, RefreshCw, Search } from 'lucide-react';
import { api, withAuth } from './api';
import { DailyReport } from './Reports';
import { StockAdjustRegister } from './StockAdjust';
import { GstReport } from './GstReport';
import { fromMaxDate, maxFilterDate, onRangeDateChange } from './DateField';
import { KeyboardSelect } from './KeyboardSelect';

type Kind = 'text' | 'date' | 'money' | 'qty' | 'int' | 'pct';
type Col = { key: string; label: string; kind?: Kind; total?: boolean };
type Def = { id: string; group: string; title: string; help: string; dates: boolean; party: 'vendor' | 'customer' | 'product' | null; party_required: boolean };
type Party = { id: number; name: string; code?: string | null };
type Result = {
  id: string; title: string; help: string; from: string | null; to: string | null; generated_at: string;
  columns: Col[]; rows: any[]; totals: Record<string, number>; summary: Array<{ label: string; value: number | string; kind?: Kind }>; count: number;
};

const DAILY = 'daily';
const GST_RETURN = 'gst_return';
const GROUP_ORDER = ['Purchase', 'Sales', 'Stock', 'Production', 'GST'];
const PARTY_LABEL = { vendor: 'Supplier', customer: 'Customer', product: 'Item' } as const;

const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const today = () => iso(new Date());
function preset(p: string): [string, string] {
  const n = new Date(); const y = n.getFullYear(); const m = n.getMonth();
  if (p === 'today') return [today(), today()];
  if (p === 'month') return [iso(new Date(y, m, 1)), today()];
  if (p === 'last') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (p === 'fy') { const fy = m >= 3 ? y : y - 1; return [`${fy}-04-01`, today()]; }
  if (p === 'lastfy') { const fy = (m >= 3 ? y : y - 1) - 1; return [`${fy}-04-01`, `${fy + 1}-03-31`]; }
  return ['2000-01-01', today()];
}
const PRESETS: Array<[string, string]> = [['today', 'Today'], ['month', 'This month'], ['last', 'Last month'], ['fy', 'This financial year'], ['lastfy', 'Last financial year'], ['all', 'All dates']];

const dmy = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : d);
const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
function fmt(v: any, kind?: Kind): string {
  if (v == null || v === '') return kind === 'money' || kind === 'qty' ? '–' : '';
  if (kind === 'money') return money(Number(v));
  if (kind === 'qty') return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  if (kind === 'int') return String(v);
  if (kind === 'pct') return `${Number(v)}%`;
  if (kind === 'date') return dmy(String(v));
  return String(v);
}
const isNum = (k?: Kind) => k === 'money' || k === 'qty' || k === 'int' || k === 'pct';

/** 6. Reports – choose any report from one list: purchase and sales ledgers, notes, supplier / customer statements, stock, production, GST, daily work. */
export function ReportsHub() {
  const [cat, setCat] = useState<{ reports: Def[]; parties: Record<string, Party[]> } | null>(null);
  const [type, setType] = useState(DAILY);
  const [range, setRange] = useState('month');
  const [[from, to], setDates] = useState<[string, string]>(preset('month'));
  const [party, setParty] = useState('');
  const [q, setQ] = useState('');
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => { api('/api/reports/catalog').then(setCat).catch((e) => setErr(e.message)); }, [tick]);

  const def = cat?.reports.find((r) => r.id === type) ?? null;
  const parties = def?.party ? cat?.parties[def.party] ?? [] : [];
  const needParty = !!def?.party_required && !party;
  const query = def ? new URLSearchParams({ type: def.id, ...(def.dates ? { from, to } : {}), ...(def.party && party ? { party } : {}) }).toString() : '';

  useEffect(() => {
    setRes(null); setErr(null); setQ('');
    if (!def || needParty) return;
    let off = false;
    setBusy(true);
    api(`/api/reports/ledger?${query}`)
      .then((r: Result) => { if (!off) setRes(r); })
      .catch((e) => { if (!off) setErr(e.message); })
      .finally(() => { if (!off) setBusy(false); });
    return () => { off = true; };
  }, [query, needParty, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (id: string) => {
    setType(id);
    // keep the chosen supplier / customer / item if the new report uses the same kind of list
    const nd = cat?.reports.find((r) => r.id === id);
    if (!nd?.party || nd.party !== def?.party) setParty('');
  };

  const groups = useMemo(() => {
    const m = new Map<string, Def[]>();
    for (const r of cat?.reports ?? []) m.set(r.group, [...(m.get(r.group) ?? []), r]);
    return [...m.entries()].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
  }, [cat]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!res || !needle) return res?.rows ?? [];
    return res.rows.filter((r) => res.columns.some((c) => fmt(r[c.key], c.kind).toLowerCase().includes(needle)));
  }, [res, q]);
  const totals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const c of res?.columns ?? []) if (c.total) t[c.key] = rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0);
    return t;
  }, [res, rows]);
  const hasTotals = Object.keys(totals).length > 0;
  const firstNum = res ? res.columns.findIndex((c) => c.total) : -1;

  const ctl = 'rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900';
  const btn = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50';
  const lbl = 'mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300';

  const chooser = (
    <label className="block">
      <span className={lbl}>Report</span>
      <KeyboardSelect
        className={`${ctl} w-72 font-medium`}
        ariaLabel="Report"
        placeholder="Choose report…"
        value={type}
        onChange={pick}
        options={[
          { value: DAILY, label: 'Daily Work Report', group: 'Activity' },
          ...groups.flatMap(([g, list]) => [
            ...(g === 'GST' ? [{ value: GST_RETURN, label: 'GST Report (monthly – tax to pay)', group: g }] : []),
            ...list.map((r) => ({ value: r.id, label: r.title, group: g })),
          ]),
        ]}
      />
    </label>
  );

  if (type === GST_RETURN) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm print:hidden">{chooser}</div>
        <GstReport refreshKey={tick} />
      </div>
    );
  }

  if (type === DAILY) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm print:hidden">{chooser}</div>
        <DailyReport />
        <StockAdjustRegister />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm print:hidden xl:flex-row xl:items-end xl:justify-between">
        <div className="flex flex-wrap items-end gap-3">
          {chooser}
          {def?.dates && (
            <>
              <label className="block">
                <span className={lbl}>Period</span>
                <KeyboardSelect
                  className={ctl}
                  ariaLabel="Period"
                  placeholder="Choose period…"
                  value={range}
                  onChange={(v) => { setRange(v); if (v !== 'custom') setDates(preset(v)); }}
                  options={[
                    ...PRESETS.map(([k, v]) => ({ value: k, label: v })),
                    { value: 'custom', label: 'Choose dates' },
                  ]}
                />
              </label>
              <label className="block">
                <span className={lbl}>From</span>
                <input type="date" className={ctl} value={from} max={fromMaxDate(to)} onChange={(e) => onRangeDateChange(e, (v) => { if (v) { setRange('custom'); setDates([v, to]); } })} />
              </label>
              <label className="block">
                <span className={lbl}>To</span>
                <input type="date" className={ctl} value={to} min={from} max={maxFilterDate()} onChange={(e) => onRangeDateChange(e, (v) => { if (v) { setRange('custom'); setDates([from, v]); } })} />
              </label>
            </>
          )}
          {def?.party && (
            <label className="block">
              <span className={lbl}>{PARTY_LABEL[def.party]}</span>
              <KeyboardSelect
                className={`${ctl} w-56 ${needParty ? 'border-amber-400 dark:border-amber-600' : ''}`}
                ariaLabel={PARTY_LABEL[def.party]}
                placeholder={def.party_required ? `Choose ${PARTY_LABEL[def.party].toLowerCase()}…` : `All ${def.party === 'vendor' ? 'suppliers' : def.party === 'customer' ? 'customers' : 'items'}`}
                value={party}
                onChange={setParty}
                options={[
                  { value: '', label: def.party_required ? `Choose ${PARTY_LABEL[def.party].toLowerCase()}…` : `All ${def.party === 'vendor' ? 'suppliers' : def.party === 'customer' ? 'customers' : 'items'}` },
                  ...parties.map((p) => ({ value: String(p.id), label: `${p.name}${p.code ? ` (${p.code})` : ''}` })),
                ]}
              />
            </label>
          )}
          <label className="block">
            <span className={lbl}>Search</span>
            <span className="relative block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
              <input className={`${ctl} w-48 pl-8`} placeholder="Number, name…" value={q} onChange={(e) => setQ(e.target.value)} />
            </span>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btn} onClick={() => setTick((t) => t + 1)} title="Read the latest figures again">
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} /> Refresh
          </button>
          {needParty || !res ? (
            <button type="button" className={btn} disabled><Download className="h-4 w-4" /> Download Excel</button>
          ) : (
            <a href={withAuth(`/api/reports/ledger.csv?${query}`)} download className={btn} title="Download as a file that opens in Excel"><Download className="h-4 w-4" /> Download Excel</a>
          )}
          <button type="button" className={btn} disabled={!res} onClick={() => window.print()} title="Print, or choose “Save as PDF” in the print window">
            <Printer className="h-4 w-4" /> Print / PDF
          </button>
        </div>
      </div>

      {err && <p className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">{err}</p>}

      <article className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm print:border-0 print:shadow-none">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-5 py-4">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">ERP Suite · {def?.group ?? ''} report</div>
            <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">{def?.title ?? 'Report'}</h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {def?.dates ? `${dmy(from)} to ${dmy(to)}` : `As of ${dmy(today())}`}
              {def?.party && party && <> · {parties.find((p) => String(p.id) === party)?.name}</>}
            </p>
          </div>
          <div className="text-right text-xs text-slate-500 dark:text-slate-400">
            {res && <>Generated {res.generated_at}<br />{rows.length} {rows.length === 1 ? 'entry' : 'entries'}{q && res.count !== rows.length ? ` of ${res.count}` : ''}</>}
          </div>
        </header>

        {res && res.summary.length > 0 && (
          <div className="grid grid-cols-1 divide-y divide-slate-200 dark:divide-slate-800 border-b border-slate-200 dark:border-slate-800 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {res.summary.map((s) => (
              <div key={s.label} className="px-5 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{s.label}</div>
                <div className="mt-0.5 truncate text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{fmt(s.value, s.kind)}</div>
              </div>
            ))}
          </div>
        )}

        <div className="px-5 py-4">
          {needParty && (
            <p className="flex flex-col items-center gap-2 rounded-md border border-dashed border-slate-300 dark:border-slate-700 px-3 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              <FileBarChart className="h-6 w-6 text-slate-400" />
              Choose the {def ? PARTY_LABEL[def.party!].toLowerCase() : ''} above to see the statement.
            </p>
          )}
          {!needParty && !res && !err && <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">Loading…</p>}
          {res && rows.length === 0 && (
            <p className="rounded-md border border-dashed border-slate-300 dark:border-slate-700 px-3 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              {res.count === 0 ? (def?.dates ? 'Nothing recorded in this period.' : 'Nothing to show yet.') : 'Nothing matches the search.'}
            </p>
          )}
          {res && rows.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/50 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="w-10 px-3 py-2 font-semibold">#</th>
                    {res.columns.map((c) => (
                      <th key={c.key} className={`whitespace-nowrap px-3 py-2 font-semibold ${isNum(c.kind) ? 'text-right' : ''}`}>{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className="border-t border-slate-100 dark:border-slate-800 align-top hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-3 py-2 tabular-nums text-slate-500 dark:text-slate-400">{i + 1}</td>
                      {res.columns.map((c) => (
                        <td key={c.key} className={`px-3 py-2 ${isNum(c.kind) ? 'whitespace-nowrap text-right tabular-nums' : c.kind === 'date' ? 'whitespace-nowrap tabular-nums' : ''} ${c.key === 'number' ? 'whitespace-nowrap font-medium text-slate-900 dark:text-slate-100' : 'text-slate-700 dark:text-slate-300'}`}>
                          {fmt(r[c.key], c.kind)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {hasTotals && (
                  <tfoot>
                    <tr className="border-t-2 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 font-semibold text-slate-900 dark:text-slate-100">
                      <td className="px-3 py-2" colSpan={Math.max(firstNum, 0) + 1}>Total</td>
                      {res.columns.slice(Math.max(firstNum, 0)).map((c) => (
                        <td key={c.key} className={`whitespace-nowrap px-3 py-2 ${isNum(c.kind) ? 'text-right tabular-nums' : ''}`}>
                          {c.total ? fmt(c.kind === 'qty' ? Math.round(totals[c.key] * 1000) / 1000 : Math.round(totals[c.key] * 100) / 100, c.kind) : ''}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </div>
      </article>
    </div>
  );
}
