import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Lock, Minus, Plus, Printer, SlidersHorizontal, X } from 'lucide-react';
import { api, isAdmin } from './api';
import { fromMaxDate, maxFilterDate, onRangeDateChange } from './DateField';
import { KeyboardSelect } from './KeyboardSelect';

/**
 * Admin-only stock adjustment (add / remove stock by hand) and the adjustment register.
 * The server also checks the Admin PIN session, so nobody else can save one even by calling the API.
 */
const qtyFmt = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const rupees = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dmy = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('-') : '');
const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const monthStart = () => `${todayLocal().slice(0, 7)}-01`;
export const STORE_NAME: Record<string, string> = {
  RECEIVING: 'Receiving', RAW_MATERIAL_STORE: 'Raw material store', SPARE_PARTS_STORE: 'Spare parts store', QUARANTINE: 'Quarantine',
  WIP_LINE: 'Production line', FINISHED_GOODS_STORE: 'Finished goods store', DAMAGED_HOLD: 'Damaged items area',
};
const ctl = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:border-slate-700 dark:bg-slate-950 dark:focus:ring-indigo-900';
// Add = blue, Remove = amber (no red / green)
export const ADJ_CHIP: Record<string, string> = {
  ADD: 'bg-blue-100 text-blue-900 ring-1 ring-inset ring-blue-300 dark:bg-blue-950/60 dark:text-blue-200 dark:ring-blue-800',
  REMOVE: 'bg-amber-100 text-amber-900 ring-1 ring-inset ring-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:ring-amber-800',
};

/** Shown to everyone who is not Admin. */
export function AdminOnlyNote() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-400" title="Switch to Admin or Owner (with the PIN) at the top of the page">
      <Lock className="h-3.5 w-3.5" /> Only Admin / Owner can add / remove stock
    </span>
  );
}

/** Add or remove stock – Admin only, reason mandatory. */
export function StockAdjustForm({ productId, initialType, onClose, onSaved }: {
  productId?: number | null;
  initialType?: 'ADD' | 'REMOVE';
  onClose: () => void;
  onSaved: (r: any) => void;
}) {
  const [opts, setOpts] = useState<{ reasons: Record<string, Record<string, string>>; stores: string[] } | null>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [type, setType] = useState<'ADD' | 'REMOVE'>(initialType ?? 'REMOVE');
  const [pid, setPid] = useState<string>(productId ? String(productId) : '');
  const [detail, setDetail] = useState<any>(null);
  const [store, setStore] = useState('');
  const [qty, setQty] = useState('');
  const [reasonCode, setReasonCode] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api('/api/stock/adjust-options').then(setOpts).catch((e) => setErr(e.message));
    api('/api/products').then(setProducts).catch(() => {});
  }, []);
  useEffect(() => {
    setDetail(null);
    if (!pid) return;
    api(`/api/stock/current/${pid}`).then((d) => {
      setDetail(d);
      // default store: where the product is kept (largest qty)
      const best = [...(d.stores as any[])].filter((s) => s.store !== 'RECEIVING').sort((a, b) => b.qty - a.qty)[0];
      setStore((s) => s || best?.store || '');
    }).catch(() => {});
  }, [pid]);
  useEffect(() => { setReasonCode(''); }, [type]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
        e.preventDefault();
        active.blur();
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const inStore = Number((detail?.stores as any[] | undefined)?.find((s) => s.store === store)?.qty ?? 0);
  const n = Number(qty);
  const after = Number.isFinite(n) && n > 0 ? Math.round((inStore + (type === 'ADD' ? n : -n)) * 1000) / 1000 : null;
  const tooMuch = type === 'REMOVE' && n > inStore;
  const unit = detail?.product?.unit ?? '';
  const ready = pid && store && n > 0 && !tooMuch && reasonCode && reason.trim().length >= 5;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin()) { setErr('Only the Admin or the Owner can add or remove stock. Switch to Admin or Owner (with the PIN) at the top of the page.'); return; }
    if (!reasonCode) { setErr('Choose the reason type.'); return; }
    if (reason.trim().length < 5) { setErr('Write the reason (at least 5 letters) – it is mandatory.'); return; }
    setSaving(true); setErr(null);
    try {
      const r = await api('/api/stock/adjustments', { method: 'POST', body: JSON.stringify({ type, product_id: Number(pid), store, qty: n, reason_code: reasonCode, reason: reason.trim() }) });
      onSaved(r);
    } catch (ex: any) {
      setErr(ex.message);
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form onSubmit={save} className="w-full max-w-xl rounded-xl bg-white shadow-xl dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100"><SlidersHorizontal className="h-5 w-5 text-indigo-500" /> Stock adjustment <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">Admin / Owner</span></h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-4 px-5 py-4 text-sm">
          {!isAdmin() && (
            <p className="flex items-center gap-2 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"><Lock className="h-4 w-4" /> Only the Admin or the Owner can do this. Switch to Admin or Owner at the top of the page.</p>
          )}
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Add or remove">
            {(['ADD', 'REMOVE'] as const).map((t) => (
              <button key={t} type="button" onClick={() => setType(t)} aria-pressed={type === t}
                className={`inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 font-semibold ${type === t
                  ? (t === 'ADD' ? 'border-blue-600 bg-blue-600 text-white' : 'border-amber-500 bg-amber-500 text-slate-900')
                  : 'border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                {t === 'ADD' ? <><Plus className="h-4 w-4" /> Add stock</> : <><Minus className="h-4 w-4" /> Remove stock</>}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">Product <span className="text-red-600">*</span></span>
              <KeyboardSelect
                className={ctl}
                ariaLabel="Product"
                placeholder="Choose the product…"
                value={pid}
                onChange={(v) => { setPid(v); setStore(''); }}
                options={products.map((p) => ({ value: String(p.id), label: `${p.sku} – ${p.name}` }))}
              />
            </label>
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">Store <span className="text-red-600">*</span></span>
              <KeyboardSelect
                className={ctl}
                ariaLabel="Store"
                placeholder="Choose…"
                disabled={!pid}
                value={store}
                onChange={setStore}
                options={(opts?.stores ?? []).map((s) => {
                  const q = Number((detail?.stores as any[] | undefined)?.find((x) => x.store === s)?.qty ?? 0);
                  return { value: s, label: `${STORE_NAME[s] ?? s} (${qtyFmt(q)})` };
                })}
              />
            </label>
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">Quantity to {type === 'ADD' ? 'add' : 'remove'} <span className="text-red-600">*</span></span>
              <div className="flex items-center gap-2">
                <input className={ctl} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0" />
                <span className="text-slate-500">{unit}</span>
              </div>
            </label>
          </div>

          {pid && store && (
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-slate-200 px-2 py-2 dark:border-slate-700"><div className="text-xs text-slate-500">In store now</div><div className="font-semibold tabular-nums">{qtyFmt(inStore)} {unit}</div></div>
              <div className={`rounded-lg px-2 py-2 ${ADJ_CHIP[type]}`}><div className="text-xs">{type === 'ADD' ? 'Add' : 'Remove'}</div><div className="font-semibold tabular-nums">{type === 'ADD' ? '+' : '−'}{n > 0 ? qtyFmt(n) : 0} {unit}</div></div>
              <div className="rounded-lg border border-slate-200 px-2 py-2 dark:border-slate-700"><div className="text-xs text-slate-500">After</div><div className="font-semibold tabular-nums">{after == null ? '—' : tooMuch ? 'not enough' : `${qtyFmt(after)} ${unit}`}</div></div>
            </div>
          )}
          {tooMuch && <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Only {qtyFmt(inStore)} {unit} is in this store – you cannot remove more than that.</p>}

          <label className="block">
            <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">Why is stock being {type === 'ADD' ? 'added' : 'removed'}? <span className="text-red-600">*</span></span>
            <KeyboardSelect
              className={ctl}
              ariaLabel="Reason type"
              placeholder="Choose the reason type…"
              value={reasonCode}
              onChange={setReasonCode}
              options={Object.entries(opts?.reasons?.[type] ?? {}).map(([k, v]) => ({ value: k, label: v }))}
            />
          </label>
          <label className="block">
            <span className="mb-1 block font-medium text-slate-700 dark:text-slate-300">Reason – what happened <span className="text-red-600">*</span></span>
            <textarea className={`${ctl} min-h-[72px]`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={type === 'ADD' ? 'e.g. Physical count on 8 Dec found 5 extra boxes on rack B2' : 'e.g. 3 pieces broken while unloading – checked by store keeper'} />
            <span className="mt-1 flex justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Mandatory. It is saved with the stock movement and shown in the reports.</span><span>{reason.trim().length}/300</span>
            </span>
          </label>
          {err && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{err}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Cancel</button>
          <button disabled={!ready || saving || !isAdmin()} className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
            {saving ? 'Saving…' : type === 'ADD' ? 'Add to stock' : 'Remove from stock'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/** Register of every Admin stock adjustment – date range, type filter, totals by reason, Excel and print. */
export function StockAdjustRegister({ refreshKey }: { refreshKey?: unknown }) {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayLocal());
  const [type, setType] = useState('');
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const qs = useMemo(() => `from=${from}&to=${to}${type ? `&type=${type}` : ''}`, [from, to, type]);
  useEffect(() => { api(`/api/stock/adjustments?${qs}`).then((r) => { setRep(r); setErr(null); }).catch((e) => setErr(e.message)); }, [qs, refreshKey]);

  return (
    <section className="print-area overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50 sm:px-5">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Stock adjustment report (Admin)
          </h2>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">Every time stock was added or removed by hand – who did it, why, and the quantity before and after.</p>
        </div>
        <div className="no-print flex gap-2">
          <a href={`/api/stock/adjustments.csv?${qs}`} className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"><Download className="h-4 w-4" /> Excel</a>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"><Printer className="h-4 w-4" /> Print</button>
        </div>
      </header>
      <div className="space-y-4 p-4 sm:p-5">
        <div className="no-print flex flex-wrap items-end gap-2">
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">From</span><input type="date" className={ctl} value={from} max={fromMaxDate(to)} onChange={(e) => onRangeDateChange(e, setFrom)} /></label>
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">To</span><input type="date" className={ctl} value={to} min={from} max={maxFilterDate()} onChange={(e) => onRangeDateChange(e, setTo)} /></label>
          <label className="block w-44"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Show</span>
            <KeyboardSelect
              className={ctl}
              ariaLabel="Show"
              placeholder="Added and removed"
              value={type}
              onChange={setType}
              options={[
                { value: '', label: 'Added and removed' },
                { value: 'ADD', label: 'Added only' },
                { value: 'REMOVE', label: 'Removed only' },
              ]}
            />
          </label>
        </div>
        {err && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{err}</p>}
        {rep && (
          <>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Tile label="Adjustments" value={String(rep.totals.count)} />
              <Tile label={`Added (${rep.totals.added})`} value={rupees(rep.totals.added_value)} cls={ADJ_CHIP.ADD} />
              <Tile label={`Removed (${rep.totals.removed})`} value={rupees(rep.totals.removed_value)} cls={ADJ_CHIP.REMOVE} />
              <Tile label="Net value" value={`${rep.totals.added_value - rep.totals.removed_value < 0 ? '−' : '+'}${rupees(Math.abs(rep.totals.added_value - rep.totals.removed_value))}`} />
            </div>
            {rep.rows.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">No stock was added or removed by hand in these dates.</p>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1050px] text-sm">
                    <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className="py-2 pl-4 pr-3 font-semibold">No. / date</th><th className="py-2 pr-3 font-semibold">Product</th><th className="py-2 pr-3 font-semibold">Store</th>
                      <th className="py-2 pr-3 text-right font-semibold">Qty</th><th className="py-2 pr-3 text-right font-semibold">Before → after</th>
                      <th className="py-2 pr-3 text-right font-semibold">Value</th><th className="py-2 pr-3 font-semibold">Reason</th><th className="py-2 pr-3 font-semibold">Done by</th>
                    </tr></thead>
                    <tbody>
                      {rep.rows.map((r: any) => (
                        <tr key={r.id} className={`border-b-2 border-white align-top dark:border-slate-900 ${r.type === 'ADD' ? 'bg-blue-50 dark:bg-blue-900/25' : 'bg-amber-50 dark:bg-amber-900/20'}`}>
                          <td className={`py-2 pl-3 pr-3 border-l-4 ${r.type === 'ADD' ? 'border-l-blue-600 dark:border-l-blue-400' : 'border-l-amber-500'}`}>
                            <div className="font-semibold">{r.number}</div><div className="text-xs text-slate-500 dark:text-slate-400">{dmy(r.date)} · {String(r.created_at).slice(11, 16)}</div>
                          </td>
                          <td className="py-2 pr-3"><div className="font-medium">{r.product_name}</div><div className="font-mono text-xs text-slate-500 dark:text-slate-400">{r.sku}</div></td>
                          <td className="py-2 pr-3">{STORE_NAME[r.store] ?? r.store}</td>
                          <td className="py-2 pr-3 text-right"><span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${ADJ_CHIP[r.type]}`}>{r.type === 'ADD' ? '+' : '−'}{qtyFmt(r.qty)} {r.unit}</span></td>
                          <td className="py-2 pr-3 text-right tabular-nums text-slate-600 dark:text-slate-300">{qtyFmt(r.qty_before)} → <strong className="text-slate-900 dark:text-slate-100">{qtyFmt(r.qty_after)}</strong></td>
                          <td className="py-2 pr-3 text-right tabular-nums">{r.value ? rupees(r.value) : '–'}</td>
                          <td className="max-w-xs py-2 pr-3"><div className="font-medium">{r.reason_label}</div><div className="text-xs text-slate-600 dark:text-slate-400">{r.reason}</div></td>
                          <td className="py-2 pr-3">{r.done_by}<div className="text-xs text-slate-500 dark:text-slate-400">{r.done_role === 'OWNER' ? 'Owner' : 'Admin'}</div></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div>
                  <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">By reason</h3>
                  <div className="flex flex-wrap gap-2">
                    {rep.by_reason.map((b: any) => (
                      <span key={`${b.type}:${b.reason_code}`} className={`rounded-md px-2.5 py-1 text-xs font-medium ${ADJ_CHIP[b.type]}`}>
                        {b.type === 'ADD' ? 'Added' : 'Removed'} · {b.reason_label}: {b.count} · {rupees(b.value)}
                      </span>
                    ))}
                  </div>
                </div>
              </>
            )}
            <p className="text-xs text-slate-500 dark:text-slate-400">Value = quantity × last purchase rate. Also listed in the Daily work report under “Stock adjustment (Admin)”.</p>
          </>
        )}
      </div>
    </section>
  );
}

function Tile({ label, value, cls }: { label: string; value: string; cls?: string }) {
  return (
    <div className={`rounded-lg px-3 py-2 ${cls ?? 'border border-slate-200 dark:border-slate-800'}`}>
      <div className="text-xs opacity-80">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}
