import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Boxes, FileText, Minus, Plus, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { api, isAdmin } from './api';
import { AdminOnlyNote, StockAdjustForm, StockAdjustRegister } from './StockAdjust';

const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const dateFmt = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '—');
const CATEGORY: Record<string, string> = { RAW_MATERIAL: 'Raw material', SPARE_PART: 'Spare part', SEMI_FINISHED: 'Semi-finished', FINISHED_GOOD: 'Finished good' };
const STORE: Record<string, string> = {
  RECEIVING: 'Receiving – waiting to be checked in Receive Goods', RAW_MATERIAL_STORE: 'Raw material store', SPARE_PARTS_STORE: 'Spare parts store', QUARANTINE: 'Quarantine',
  WIP_LINE: 'Production line', FINISHED_GOODS_STORE: 'Finished goods store', DAMAGED_HOLD: 'Damaged items area',
};
const MOVE: Record<string, string> = {
  PURCHASE: 'Purchase entry', PURCHASE_EDIT: 'Purchase entry edited (old qty out)', SALE: 'Sale', GRN_ACCEPTED: 'Checked → sent to warehouse', GRN_CHECKED: 'Checked (out of Receiving)', GRN_DAMAGED: 'Damaged on arrival',
  REALLOCATION_OUT: 'Moved out', REALLOCATION_IN: 'Moved in', VENDOR_RETURN: 'Returned to vendor',
  ADMIN_ADD: 'Added by Admin / Owner (adjustment)', SALES_RETURN: 'Debit note – goods back from customer', SALES_RETURN_DAMAGED: 'Debit note – damaged goods back', ADMIN_REMOVE: 'Removed by Admin / Owner (adjustment)', PURCHASE_RETURN: 'Credit note (goods returned to supplier)', MFG_CONSUME: 'Used in production (manufacturing journal)', MFG_PRODUCE: 'Made in production (manufacturing journal)', MFG_BYPRODUCT: 'By-product / scrap from production',
};

/**
 * Stock control – Current stock. Filled automatically: every purchase entry adds its items,
 * editing a purchase entry corrects them, and sales take them out. Nothing is entered here by hand.
 */
export function CurrentStock() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [viewId, setViewId] = useState<number | null>(null);
  const [adjust, setAdjust] = useState<{ productId: number | null; type: 'ADD' | 'REMOVE' } | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const admin = isAdmin();

  const load = () => api('/api/stock/current').then((r) => { setRows(r); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, 15000); // keeps itself up to date while the page is open
    return () => clearInterval(t);
  }, []);

  const list = (rows ?? []).filter((r) => !q.trim() || `${r.sku} ${r.name}`.toLowerCase().includes(q.trim().toLowerCase()));
  const totalValue = list.reduce((a, r) => a + r.value, 0);

  return (
    <div className="space-y-5">
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100"><Boxes className="h-5 w-5 text-indigo-500" /> Current Stock</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">Updated automatically from every purchase entry (and sales). New bills wait in Receiving until checked in Receive Goods.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="relative">
            <Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item code or name"
              className="w-56 rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950" />
          </label>
          {admin ? (
            <>
              <button onClick={() => setAdjust({ productId: null, type: 'ADD' })} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-700"><Plus className="h-4 w-4" /> Add stock</button>
              <button onClick={() => setAdjust({ productId: null, type: 'REMOVE' })} className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 text-sm font-semibold text-slate-900 hover:bg-amber-400"><Minus className="h-4 w-4" /> Remove stock</button>
            </>
          ) : <AdminOnlyNote />}
          <button onClick={load} title="Load the latest stock" className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {savedMsg && <p role="status" className="mx-5 mt-4 flex items-start gap-2 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200"><span className="flex-1">{savedMsg}</span><button onClick={() => setSavedMsg(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button></p>}
      {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{err}</p>}
      {!rows && !err && <p className="p-5 text-sm text-slate-500">Loading…</p>}
      {rows && rows.length === 0 && (
        <p className="m-5 rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">No stock yet. Save a purchase entry (1. Buying) and its items appear here.</p>
      )}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto px-5 py-4">
          <table className="w-full min-w-[820px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-300 bg-slate-100 text-left text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
                <th className="px-2 py-2">Item Code</th><th className="px-2">Product Name</th><th className="px-2">Category</th>
                <th className="px-2 text-right">In Stock</th><th className="px-2">Unit</th><th className="px-2 text-right">Last Rate</th>
                <th className="px-2 text-right">Stock Value</th><th className="px-2">Last Purchase</th><th className="px-2" />
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.product_id} className="border-b border-slate-200 dark:border-slate-800">
                  <td className="px-2 py-2 font-mono text-xs">{r.sku}</td>
                  <td className="px-2 font-medium text-slate-900 dark:text-slate-100">{r.name}</td>
                  <td className="px-2 text-slate-500 dark:text-slate-400">{CATEGORY[r.category] ?? r.category}</td>
                  <td className={`px-2 text-right font-semibold tabular-nums ${r.qty <= 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{qtyFmt(r.qty)}</td>
                  <td className="px-2 text-slate-500 dark:text-slate-400">{r.unit}</td>
                  <td className="px-2 text-right tabular-nums">{r.last_rate != null ? money(r.last_rate) : '—'}</td>
                  <td className="px-2 text-right tabular-nums">{money(r.value)}</td>
                  <td className="px-2">{dateFmt(r.last_purchase)}</td>
                  <td className="px-2 text-right whitespace-nowrap">
                    {admin && (
                      <button onClick={() => setAdjust({ productId: r.product_id, type: 'REMOVE' })} title="Add or remove this product's stock (Admin)" className="mr-1.5 inline-flex items-center gap-1 rounded-lg border border-indigo-300 px-2 py-1 text-xs font-medium text-indigo-800 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-200 dark:hover:bg-indigo-950/50">
                        <SlidersHorizontal className="h-3.5 w-3.5" /> Adjust
                      </button>
                    )}
                    <button onClick={() => setViewId(r.product_id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
                      <FileText className="h-3.5 w-3.5" /> View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td className="px-2 py-2" colSpan={6}>{list.length} item{list.length === 1 ? '' : 's'}</td>
                <td className="px-2 text-right tabular-nums">{money(totalValue)}</td><td colSpan={2} />
              </tr>
            </tfoot>
          </table>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Stock value = quantity × last purchase rate.</p>
        </div>
      )}
      {viewId != null && <StockView productId={viewId} onClose={() => setViewId(null)} />}
      {adjust && (
        <StockAdjustForm productId={adjust.productId} initialType={adjust.type} onClose={() => setAdjust(null)}
          onSaved={(r) => {
            setAdjust(null);
            setSavedMsg(`${r.number}: ${r.type === 'ADD' ? 'added' : 'removed'} ${r.qty} ${r.unit} of ${r.product_name} (${r.qty_before} → ${r.qty_after}). Reason saved and added to the reports.`);
            setTick((t) => t + 1);
            load();
          }} />
      )}
    </section>
    <StockAdjustRegister refreshKey={tick} />
    </div>
  );
}

/** One product: where it is kept and every movement in and out. */
function StockView({ productId, onClose }: { productId: number; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/stock/current/${productId}`).then(setD).catch((e) => setErr(e.message)); }, [productId]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-3xl rounded-xl bg-white shadow-xl dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{d ? `${d.product.name} (${d.product.sku})` : 'Stock'}</h2>
          <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        {err && <p className="m-5 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {!d && !err && <p className="p-5 text-sm text-slate-500">Loading…</p>}
        {d && (
          <div className="space-y-4 px-5 py-4 text-sm">
            <div className="flex flex-wrap gap-3">
              <div className="rounded-lg border border-slate-200 px-4 py-2 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400">In stock</div>
                <div className="text-xl font-bold">{qtyFmt(d.qty)} <span className="text-sm font-normal text-slate-500">{d.product.unit}</span></div>
              </div>
              {d.stores.map((s: any) => (
                <div key={s.store} className="rounded-lg border border-slate-200 px-4 py-2 dark:border-slate-800">
                  <div className="text-xs text-slate-500 dark:text-slate-400">{STORE[s.store] ?? s.store}</div>
                  <div className="text-lg font-semibold">{qtyFmt(s.qty)}</div>
                </div>
              ))}
            </div>
            <div>
              <h3 className="mb-2 font-semibold text-slate-900 dark:text-slate-100">Movements (newest first)</h3>
              <table className="w-full border-collapse">
                <thead>
                  <tr className="border-b border-slate-300 bg-slate-100 text-left text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
                    <th className="px-2 py-2">Date</th><th className="px-2">What</th><th className="px-2">Reference</th><th className="px-2 text-right">In</th><th className="px-2 text-right">Out</th>
                  </tr>
                </thead>
                <tbody>
                  {d.movements.map((m: any) => (
                    <tr key={m.id} className="border-b border-slate-200 dark:border-slate-800">
                      <td className="px-2 py-1.5 whitespace-nowrap">{dateFmt(m.created_at)}</td>
                      <td className="px-2">{MOVE[m.movement_type] ?? m.movement_type}</td>
                      <td className="px-2"><span className="font-medium">{m.ref_number}</span>{m.notes ? <span className="text-slate-500 dark:text-slate-400"> · {m.notes}</span> : null}</td>
                      <td className="px-2 text-right tabular-nums text-emerald-700 dark:text-emerald-400">{m.qty_delta > 0 ? qtyFmt(m.qty_delta) : ''}</td>
                      <td className="px-2 text-right tabular-nums text-red-600 dark:text-red-400">{m.qty_delta < 0 ? qtyFmt(-m.qty_delta) : ''}</td>
                    </tr>
                  ))}
                  {d.movements.length === 0 && <tr><td colSpan={5} className="px-2 py-3 text-center text-slate-500">No movements yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
