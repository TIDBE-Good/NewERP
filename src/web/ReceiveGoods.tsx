import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, FileText, PackageCheck, Printer, X } from 'lucide-react';
import { api } from './api';
import { expiryText } from '../shared/expiryMonth';
import { KeyboardSelect } from './KeyboardSelect';

/** Until checked in 2A, goods of a saved purchase entry wait in "Receiving". */
export const WAREHOUSES = [
  { v: 'RAW_MATERIAL_STORE', l: 'Raw Material Store' },
  { v: 'SPARE_PARTS_STORE', l: 'Spare Parts Store' },
  { v: 'FINISHED_GOODS_STORE', l: 'Finished Goods Store' },
  { v: 'WIP_LINE', l: 'Production line' },
];
const whLabel = (v: string) => WAREHOUSES.find((w) => w.v === v)?.l ?? v;
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const dmy = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const n = (s: string) => (s.trim() === '' ? 0 : Number(s));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

// arrived: null = not marked yet, true = arrived, false = did not arrive
type Row = { pe_line_id: number; arrived: boolean | null; received: string; damaged: string; store: string };

const cls = {
  label: 'mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300',
  select: 'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-sm outline-none focus:border-indigo-500 disabled:opacity-50',
  cell: 'w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-sm outline-none focus:border-indigo-500 disabled:opacity-40',
  step: 'flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-200',
  num: 'flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white',
};

/**
 * 2A. Receive Goods (GRN)
 * 1. Choose the supplier → their products waiting on purchase entries are listed.
 * 2. Mark each product Arrived / Not arrived.
 * 3. Approve the good and damaged quantity of what arrived and the warehouse it goes to.
 */
export function ReceiveGoods({ refreshKey, onReceived }: { refreshKey: unknown; onReceived: (grn: any) => void }) {
  const [pending, setPending] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<any[]>([]);
  const [vendorId, setVendorId] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [date, setDate] = useState(today());
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<any>(null);

  const load = () => Promise.all([api('/api/receipts/pending'), api('/api/receipts')])
    .then(([p, r]) => { setPending(p); setReceipts(r); })
    .catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [refreshKey]);

  // Suppliers from purchase entries with products waiting for verification
  const vendor = pending.find((v) => String(v.vendor_id) === vendorId);
  const lines: any[] = vendor?.lines ?? [];
  useEffect(() => {
    setErr(null);
    setDate(today());
    setRows(lines.map((l: any) => ({ pe_line_id: l.id, arrived: null, received: String(l.qty), damaged: '', store: l.default_store })));
  }, [vendorId, lines.length]);
  const minDate = lines.reduce((m: string, l: any) => (l.pe_date > m ? l.pe_date : m), '');

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const mark = (i: number, arrived: boolean) => setRow(i, arrived ? { arrived, received: rows[i].arrived === false ? String(lines[i].qty) : rows[i].received } : { arrived, received: '0', damaged: '' });
  const status = useMemo(() => (lines.length ? lines.map((l: any, i: number) => {
    const r = rows[i];
    if (!r) return { short: 0, over: false };
    const short = r3(l.qty - n(r.received) - n(r.damaged));
    return { short, over: short < 0 };
  }) : []), [lines, rows]);
  const allMarked = rows.length > 0 && rows.every((r) => r.arrived !== null);
  const anyOver = status.some((s: any) => s.over);
  const arrivedCount = rows.filter((r) => r.arrived).length;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!vendor) { setErr('Choose the supplier.'); return; }
    const unmarked = rows.findIndex((r) => r.arrived === null);
    if (unmarked >= 0) { setErr(`${lines[unmarked].description}: mark it Arrived or Not arrived first.`); return; }
    const over = status.findIndex((s: any) => s.over);
    if (over >= 0) { setErr(`${lines[over].description}: approved + damaged is more than the ${lines[over].qty} on the bill.`); return; }
    setSaving(true);
    try {
      const grn = await api('/api/receipts', {
        method: 'POST',
        body: JSON.stringify({
          vendor_id: vendor.vendor_id,
          date,
          lines: rows.map((r) => ({ pe_line_id: r.pe_line_id, received_qty: r.arrived ? n(r.received) : 0, damaged_qty: r.arrived ? n(r.damaged) : 0, store: r.store })),
        }),
      });
      setVendorId('');
      await load();
      onReceived(grn);
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="min-w-0 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
      <header className="rounded-t-lg border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-4 py-3 sm:px-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Receive Goods (GRN)
        </h2>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">Choose the supplier – the products issued on their purchase entries are listed. Check which arrived, then approve the good and damaged quantities.</p>
      </header>
      <div className="p-4 sm:p-5">
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_170px]">
            <label className="block"><span className={cls.label}>Supplier <span className="text-red-500">*</span></span>
              <KeyboardSelect
                className={cls.select}
                ariaLabel="Supplier"
                placeholder="Choose the supplier…"
                emptyText="No products waiting – save a Purchase Entry in “1. Buying” first"
                value={vendorId}
                onChange={setVendorId}
                options={pending.map((v) => {
                  const bills = new Set(v.lines.map((l: any) => l.entry_id)).size;
                  return { value: String(v.vendor_id), label: `${v.vendor_name} · ${v.lines.length} product${v.lines.length === 1 ? '' : 's'} to verify (${bills} purchase entr${bills === 1 ? 'y' : 'ies'})` };
                })}
              /></label>
            <label className="block"><span className={cls.label}>Received on</span>
              <input type="date" className={cls.select} value={date} min={minDate || undefined} max={today()} onChange={(e) => setDate(e.target.value)} disabled={!vendor} /></label>
          </div>

          {vendor && rows.length === lines.length && (
            <>
              {/* Step 1 – has each product arrived? */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2">
                  <span className={cls.step}><span className={cls.num}>1</span> Products issued by {vendor.vendor_name} – have they arrived?</span>
                  <button type="button" onClick={() => rows.forEach((_, i) => rows[i].arrived === null && mark(i, true))}
                    className="rounded border border-emerald-300 dark:border-emerald-800 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40">Mark the rest as arrived</button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                        <th className="px-3 py-2">#</th><th className="px-2">Purchase Entry</th><th className="px-2">Item Code</th><th className="px-2">Product Name</th><th className="px-2">Batch No.</th><th className="px-2">Expiry</th>
                        <th className="px-2 text-right">Qty</th><th className="px-3 text-center">Arrived?</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l: any, i: number) => {
                        const r = rows[i];
                        if (!r) return null;
                        return (
                          <tr key={l.id} className="border-b border-slate-100 dark:border-slate-800 last:border-0">
                            <td className="px-3 py-1.5 text-slate-500">{i + 1}</td>
                            <td className="px-2 whitespace-nowrap text-xs"><span className="font-medium">{l.pe_number}</span><span className="block text-slate-500 dark:text-slate-400">Bill {l.invoice_no}</span></td>
                            <td className="px-2 font-mono text-xs">{l.item_code}</td>
                            <td className="px-2 font-medium">{l.description}</td>
                            <td className="px-2 font-mono text-xs">{l.batch_no || '—'}</td>
                            <td className="px-2 whitespace-nowrap">{l.expiry_date ? expiryText(l.expiry_date) : '—'}</td>
                            <td className="px-2 text-right tabular-nums font-semibold">{l.qty} <span className="text-xs font-normal text-slate-500">{l.unit}</span></td>
                            <td className="px-3 py-1.5">
                              <div className="flex justify-center gap-1.5">
                                <button type="button" onClick={() => mark(i, true)} aria-pressed={r.arrived === true} aria-label={`Arrived row ${i + 1}`}
                                  className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${r.arrived === true ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'}`}>✓ Arrived</button>
                                <button type="button" onClick={() => mark(i, false)} aria-pressed={r.arrived === false} aria-label={`Not arrived row ${i + 1}`}
                                  className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${r.arrived === false ? 'border-red-600 bg-red-600 text-white' : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-red-50 dark:hover:bg-red-950/40'}`}>✗ Not arrived</button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Step 2 – approve quantities of what arrived */}
              <div className={`rounded-lg border border-slate-200 dark:border-slate-800 ${allMarked ? '' : 'opacity-50'}`}>
                <div className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2">
                  <span className={cls.step}><span className={cls.num}>2</span> Approve products and damaged products</span>
                </div>
                {!allMarked ? (
                  <p className="px-3 py-3 text-sm text-slate-500 dark:text-slate-400">Mark every product above as Arrived or Not arrived first.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[760px] border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                          <th className="px-3 py-2">Product Name</th><th className="px-2 text-right">Qty</th><th className="w-28 px-2 text-right">Approved qty</th>
                          <th className="w-24 px-2 text-right">Damaged qty</th><th className="px-2 text-right">Short</th><th className="w-44 px-2">Send to warehouse</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lines.map((l: any, i: number) => {
                          const r = rows[i];
                          const s = status[i];
                          if (!r) return null;
                          if (!r.arrived) {
                            return (
                              <tr key={l.id} className="border-b border-slate-100 dark:border-slate-800 last:border-0 text-slate-500 dark:text-slate-400">
                                <td className="px-3 py-1.5">{l.description}</td><td className="px-2 text-right tabular-nums">{l.qty} {l.unit}</td>
                                <td className="px-2 text-right" colSpan={2}>Not arrived</td>
                                <td className="px-2 text-right font-semibold text-amber-600 dark:text-amber-400 tabular-nums">{l.qty}</td><td className="px-2">—</td>
                              </tr>
                            );
                          }
                          const exact = !s.over && s.short === 0 && n(r.damaged) === 0;
                          return (
                            <tr key={l.id} className="border-b border-slate-100 dark:border-slate-800 last:border-0">
                              <td className="px-3 py-1.5 font-medium">{l.description}</td>
                              <td className="px-2 text-right tabular-nums">{l.qty} <span className="text-xs text-slate-500">{l.unit}</span></td>
                              <td className="px-2"><input className={`${cls.cell} text-right`} type="number" min="0" step="any" value={r.received} onChange={(e) => setRow(i, { received: e.target.value })} aria-label={`Approved qty row ${i + 1}`} /></td>
                              <td className="px-2"><input className={`${cls.cell} text-right`} type="number" min="0" step="any" value={r.damaged} placeholder="0" onChange={(e) => setRow(i, { damaged: e.target.value })} aria-label={`Damaged qty row ${i + 1}`} /></td>
                              <td className={`px-2 text-right tabular-nums ${s.over ? 'font-semibold text-red-600 dark:text-red-400' : s.short > 0 ? 'font-semibold text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
                                {s.over ? 'Too many' : s.short > 0 ? s.short : exact ? <span className="text-emerald-600 dark:text-emerald-400">✓ Exact</span> : 0}
                              </td>
                              <td className="px-2">
                                <KeyboardSelect
                                  className={cls.cell}
                                  ariaLabel={`Warehouse row ${i + 1}`}
                                  placeholder="Choose warehouse…"
                                  value={r.store}
                                  onChange={(v) => setRow(i, { store: v })}
                                  options={WAREHOUSES.map((w) => ({ value: w.v, label: w.l }))}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Good goods go to the warehouse you choose; damaged goods go to the damaged items area. Short = on the bill but not delivered (not added to stock).</p>
            </>
          )}

          {err && <p className="rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300">{err}</p>}
          <button disabled={!vendor || saving || anyOver || !allMarked}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
            <PackageCheck className="h-4 w-4" />
            {saving ? 'Saving…' : !vendor ? 'Approve & Send to Warehouse' : !allMarked ? 'Mark every product as Arrived or Not arrived' : arrivedCount === 0 ? 'Record: nothing arrived' : 'Approve & Send to Warehouse'}
          </button>
        </form>

        <h3 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Deliveries received</h3>
        {receipts.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 px-3 py-4 text-center text-sm text-slate-500 dark:text-slate-400">No deliveries checked yet.</p>
        ) : (
          <div className="space-y-2">
            {receipts.map((g) => (
              <div key={g.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div><span className="font-semibold">{g.number}</span> · {g.vendor_name} <span className="text-xs text-slate-500 dark:text-slate-400">({g.pe_numbers} · Bill {g.invoice_nos})</span></div>
                  <span className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">{dmy(g.date)}{g.created_by ? ` · ${g.created_by}` : ''} <button type="button" onClick={() => setView(g)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"><FileText className="h-3.5 w-3.5" /> View</button></span>
                </div>
                <div className="mt-2 space-y-1">
                  {g.lines.map((l: any) => (
                    <div key={l.id} className="flex flex-wrap items-center justify-between gap-1 rounded bg-slate-50 dark:bg-slate-800/50 px-2.5 py-1.5 text-xs">
                      <span><strong>{l.product_name}</strong>{l.batch_no ? <span className="text-slate-500"> · batch {l.batch_no}</span> : null} → {whLabel(l.store)}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {l.received_qty || l.damaged_qty ? `Approved ${l.received_qty}` : 'Not arrived'}{l.damaged_qty ? ` · Damaged ${l.damaged_qty}` : ''}{l.short_qty ? ` · Short ${l.short_qty}` : ''} of {l.billed_qty} {l.unit}
                        {!l.damaged_qty && !l.short_qty && <CheckCircle2 className="ml-1 inline h-3.5 w-3.5 text-emerald-600" />}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {view && <GrnView kind="pe" receipt={view} onClose={() => setView(null)} />}
    </section>
  );
}

const STORE_LABEL: Record<string, string> = {
  RECEIVING: 'Receiving', RAW_MATERIAL_STORE: 'Raw Material Store', SPARE_PARTS_STORE: 'Spare Parts Store', QUARANTINE: 'Waiting for quality check',
  WIP_LINE: 'Production line', FINISHED_GOODS_STORE: 'Finished Goods Store', DAMAGED_HOLD: 'Damaged items area',
};
const QC_LABEL: Record<string, string> = { NA: 'Not needed', PENDING: 'Waiting', PASSED: 'Passed', FAILED: 'Failed' };

/**
 * Read-only GRN form with Print.
 * kind 'po' = earlier delivery against a purchase order (loaded from /api/grns/:id);
 * kind 'pe' = delivery checked against a purchase entry (the receipt object is passed in).
 */
export function GrnView({ kind, id, receipt, onClose }: { kind: 'po' | 'pe'; id?: number; receipt?: any; onClose: () => void }) {
  const [g, setG] = useState<any>(kind === 'pe' ? receipt : null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (kind === 'po' && id != null) api(`/api/grns/${id}`).then(setG).catch((e) => setErr(e.message)); }, [kind, id]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const kv = (k: string, v: React.ReactNode) => (
    <div key={k} className="grid grid-cols-[120px_1fr] gap-2 py-0.5"><span className="text-slate-500 dark:text-slate-400">{k}</span><span className="font-medium">{v}</span></div>
  );
  const th = 'px-2 py-2';
  const num = 'px-2 text-right tabular-nums';
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 print:static print:bg-white print:p-0" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="print-area w-full max-w-5xl rounded-xl bg-white dark:bg-slate-900 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Goods Received Note{g ? ` – ${g.number}` : ''}</h2>
          <div className="no-print flex items-center gap-2">
            <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800"><Printer className="h-4 w-4" /> Print</button>
            <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>
        {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {!g && !err && <p className="p-5 text-sm text-slate-500">Loading…</p>}
        {g && (
          <div className="space-y-4 px-5 py-4 text-sm">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                {kv('GRN No.', g.number)}
                {kv('Received on', dmy(g.date))}
                {kv('Supplier', g.vendor_name)}
              </div>
              <div>
                {kind === 'po' ? kv('Purchase order', g.po_number) : kv('Purchase entry', g.pe_numbers)}
                {kind === 'pe' && kv('Supplier bill', g.invoice_nos)}
                {kind === 'po' && kv('Quality check', g.qc_required ? 'Required' : 'Not required')}
                {kind === 'po' && g.vehicle_no && kv('Vehicle no.', g.vehicle_no)}
                {g.created_by && kv('Received by', g.created_by)}
              </div>
            </div>
            <div className="overflow-x-auto">
              {kind === 'pe' ? (
                <table className="w-full min-w-[760px] border-collapse">
                  <thead>
                    <tr className="border-b border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-left text-xs text-slate-600 dark:text-slate-400">
                      <th className={th}>#</th><th className={th}>Purchase Entry</th><th className={th}>Item Code</th><th className={th}>Product Name</th><th className={th}>Batch No.</th>
                      <th className={`${th} text-right`}>On bill</th><th className={`${th} text-right`}>Approved</th><th className={`${th} text-right`}>Damaged</th><th className={`${th} text-right`}>Short</th><th className={th}>Sent to</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.lines.map((l: any, i: number) => (
                      <tr key={l.id} className="border-b border-slate-200 dark:border-slate-800">
                        <td className="px-2 py-1.5">{i + 1}</td><td className="px-2 text-xs">{l.pe_number}</td><td className="px-2 font-mono text-xs">{l.item_code}</td><td className="px-2">{l.product_name}</td><td className="px-2 font-mono text-xs">{l.batch_no || '—'}</td>
                        <td className={num}>{l.billed_qty} {l.unit}</td><td className={num}>{l.received_qty}</td><td className={num}>{l.damaged_qty || ''}</td>
                        <td className={`${num} ${l.short_qty ? 'font-semibold text-amber-600' : ''}`}>{l.short_qty || ''}</td><td className="px-2">{STORE_LABEL[l.store] ?? l.store}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full min-w-[820px] border-collapse">
                  <thead>
                    <tr className="border-b border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-left text-xs text-slate-600 dark:text-slate-400">
                      <th className={th}>#</th><th className={th}>Item Code</th><th className={th}>Product Name</th>
                      <th className={`${th} text-right`}>Received</th><th className={`${th} text-right`}>Good</th><th className={`${th} text-right`}>Damaged</th><th className={`${th} text-right`}>Rejected</th>
                      <th className={`${th} text-right`}>Rate</th><th className={th}>Quality check</th><th className={th}>Kept in</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.lines.map((l: any, i: number) => (
                      <tr key={l.id} className="border-b border-slate-200 dark:border-slate-800">
                        <td className="px-2 py-1.5">{i + 1}</td><td className="px-2 font-mono text-xs">{l.sku}</td><td className="px-2">{l.product_name}</td>
                        <td className={num}>{l.received_qty} {l.unit}</td><td className={num}>{l.accepted_qty}</td><td className={num}>{l.damaged_qty || ''}</td><td className={num}>{l.rejected_qty || ''}</td>
                        <td className={num}>₹{Number(l.unit_rate).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                        <td className={`px-2 ${l.qc_status === 'PENDING' ? 'font-semibold text-amber-600' : l.qc_status === 'FAILED' ? 'text-red-600' : ''}`}>{QC_LABEL[l.qc_status] ?? l.qc_status}</td>
                        <td className="px-2">{STORE_LABEL[l.assigned_store] ?? l.assigned_store}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {g.notes && <p className="text-slate-600 dark:text-slate-400">Notes: {g.notes}</p>}
            <div className="hidden justify-between pt-10 text-xs text-slate-500 print:flex"><span>Received by (store)</span><span>Checked by</span><span>Authorised signatory</span></div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
