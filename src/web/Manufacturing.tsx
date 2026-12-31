import React, { useEffect, useMemo, useState } from 'react';
import { Eye, Factory, Pencil, Plus, Save, Trash2, X } from 'lucide-react';
import { api } from './api';
import { DocModal, Panel } from './PurchaseBook';
import { KeyboardSelect } from './KeyboardSelect';
import { DateField } from './DateField';
import { inWords } from './Sales';
import { ShareButton, SharePanel } from './ShareDoc';
import { calcJournal, calcMfgBill, MFG_GST_RATES } from '../shared/mfgCalc';
import { sizeByPrice, suggestRawMaterials, typicalRate } from '../shared/mfgSuggest';

/**
 * 3. Production – only what is needed:
 * the product to make and how much, the raw materials used (kg / pcs …) and their cost.
 * Raw materials are taken from wherever they are in stock; the product goes to its usual store.
 */

const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const dmy = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const n = (s: string) => (s.trim() === '' ? 0 : Number(s));
const dec = (s: string, places = 3) => {
  const c = s.replace(/[^\d.]/g, '');
  const [a, ...b] = c.split('.');
  return b.length ? `${a}.${b.join('').slice(0, places)}` : a;
};

const ctl = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:focus:ring-indigo-900';
const btnMain = 'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50';
const btnLine = 'inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800';
const lbl = 'mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400';
const th = 'px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400';

/** Products that are made vs. raw materials that are used up */
const MADE = ['FINISHED_GOOD', 'SEMI_FINISHED'];
const RAW = ['RAW_MATERIAL', 'SPARE_PART'];

/**
 * auto: the quantity is worked out until it is typed over –
 *  per_unit (from the recipe) × quantity to make, or
 *  share (suggested) of the price to quote less the margin ÷ rate.
 */
type Raw = { product_id: string; qty: string; rate: string; disc: string; gst: string; per_unit?: number; share?: number; est?: boolean; auto?: boolean };
type Head = { date: string; product_id: string; qty: string; price: string };
const EMPTY: Raw = { product_id: '', qty: '', rate: '', disc: '', gst: '18' };
const r3s = (x: number) => String(Math.round(x * 1000) / 1000);

type Options = {
  stock: { product_id: number; store: string; qty: number }[];
  rates: Record<string, { last_rate: number }>;
  recipes: Record<string, { from: string; lines: { product_id: number; qty_per_unit: number }[] }>;
  next_number: string;
};

export function ManufacturingModule({ products, refreshKey, onChanged, notify }: {
  products: any[]; refreshKey: number; onChanged: () => void; notify: (m: string) => void;
}) {
  const [opt, setOpt] = useState<Options | null>(null);
  const [list, setList] = useState<any[]>([]);
  const [view, setView] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  /** Bill being edited (loaded into the form above) */
  const [editing, setEditing] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);
  const startEdit = async (id: number) => {
    try {
      const j = await api(`/api/manufacturing/journals/${id}`);
      setEditing(j); setView(null);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (ex: any) { notify(ex.message); }
  };
  useEffect(() => {
    api('/api/manufacturing/options').then(setOpt).catch(() => setOpt(null));
    api('/api/manufacturing/journals').then(setList).catch(() => setList([]));
  }, [refreshKey, tick]);

  return (
    <div className="space-y-5">
      <ProductionForm products={products} opt={opt} editing={editing} onCancelEdit={() => setEditing(null)}
        onSaved={(j) => { setEditing(null); notify(`${j.number} ${editing ? 'updated' : 'saved'} – ${qtyFmt(j.qty)} ${j.unit} ${j.product_name} made. Total ₹${money(j.total_amount)} incl. GST ₹${money(j.gst_amount)} (₹${money(j.rate)} per ${j.unit} before GST). Stock updated.`); setTick((t) => t + 1); onChanged(); setView(j.id); }} />
      <ProductionList list={list} onView={setView} onEdit={startEdit} onDelete={setDeleting} editingId={editing?.id} />
      {view != null && <ProductionView id={view} onClose={() => setView(null)} />}
      {deleting && <DeleteBill bill={deleting} onClose={() => setDeleting(null)}
        onDeleted={(no) => { if (editing?.id === deleting.id) setEditing(null); setDeleting(null); notify(`${no} deleted – raw materials put back into stock and the product taken out. The next bill will use ${no} again.`); setTick((t) => t + 1); onChanged(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3A Production entry: product + quantity, raw materials + cost
// ---------------------------------------------------------------------------
/** Raw materials are sized so they cost the price to quote (total) less this margin */
const MARGIN_PCT = 20;

function ProductionForm({ products, opt, onSaved, editing, onCancelEdit }: { products: any[]; opt: Options | null; onSaved: (j: any) => void; editing?: any; onCancelEdit: () => void }) {
  const blank = (): Head => ({ date: todayLocal(), product_id: '', qty: '', price: '' });
  const [h, setH] = useState<Head>(blank);
  const [rows, setRows] = useState<Raw[]>([]);
  // Overall discount – taken before GST
  const [disc, setDisc] = useState<{ type: 'AMT' | 'PCT'; value: string }>({ type: 'AMT', value: '' });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Edit: load the bill into the form (a raw material taken from two stores is one row)
  useEffect(() => {
    if (!editing) return;
    const m = new Map<number, any>();
    for (const c of editing.components ?? []) {
      const x = m.get(c.product_id);
      if (x) x.qty = Math.round((x.qty + c.qty) * 1000) / 1000; else m.set(c.product_id, { ...c });
    }
    setH({ date: editing.date, product_id: String(editing.product_id), qty: String(editing.qty), price: editing.quote_total != null ? String(editing.quote_total) : '' });
    setRows([...m.values()].map((c) => ({ product_id: String(c.product_id), qty: String(c.qty), rate: String(c.rate), disc: c.disc_pct ? String(c.disc_pct) : '', gst: String(c.gst_rate ?? 18), auto: false })));
    setDisc({ type: editing.discount_type === 'PCT' ? 'PCT' : 'AMT', value: editing.discount_value ? String(editing.discount_value) : '' });
    setErr(null);
  }, [editing?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const prod = (id: string) => products.find((p) => String(p.id) === id);
  const product = prod(h.product_id);
  const made = products.filter((p) => MADE.includes(p.category));
  const raws = products.filter((p) => RAW.includes(p.category));
  // raw materials grouped as in the raw materials list (Main category › Subcategory)
  const rawGroups = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const p of raws) {
      const g = p.material_group || (p.category === 'SPARE_PART' ? 'Spare parts' : 'Other raw materials');
      m.set(g, [...(m.get(g) ?? []), p]);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([g, ps]) => [g, ps.sort((x: any, y: any) => x.name.localeCompare(y.name))] as const);
  }, [products]); // eslint-disable-line react-hooks/exhaustive-deps
  // usable stock of a raw material, all stores together (not quarantine / damaged)
  // when editing, what this bill used goes back to stock first
  const inStock = (pid: string) => (opt?.stock ?? [])
    .filter((s) => String(s.product_id) === pid && !['QUARANTINE', 'DAMAGED_HOLD', 'RECEIVING'].includes(s.store))
    .reduce((t, s) => t + s.qty, 0)
    + (editing?.components ?? []).filter((c: any) => String(c.product_id) === pid).reduce((t: number, c: any) => t + c.qty, 0);
  const lastRate = (pid: string) => opt?.rates?.[pid]?.last_rate ?? 0;
  /** GST % of a raw material (its own rate from the product master) */
  const gstOf = (id: string) => { const g = Math.round(Number(prod(id)?.gst_rate ?? 18)); return (MFG_GST_RATES as readonly number[]).includes(g) ? String(g) : '18'; };
  /** Rate of a raw material: last purchase → standard cost → typical market rate (est.) */
  const rateOf = (id: string) => {
    const p = prod(id); const bought = lastRate(id) || p?.standard_cost || 0; const rate = bought || (p ? typicalRate(p.name) : 0);
    return { rate, est: !bought && rate > 0 };
  };
  /**
   * Which raw materials and each one's share of the cost:
   * made before → its last production (share = that material's cost at today's rate);
   * first time → suggested from the product name.
   */
  const materialsFor = (pid: string): Raw[] => {
    const rc = opt?.recipes?.[pid];
    if (rc?.lines.length) {
      const ls = rc.lines.map((l) => ({ id: String(l.product_id), per: l.qty_per_unit, ...rateOf(String(l.product_id)) }));
      const tot = ls.reduce((t, l) => t + l.per * l.rate, 0);
      return ls.map((l) => ({ product_id: l.id, per_unit: l.per, share: tot > 0 ? (l.per * l.rate) / tot : 1 / ls.length, est: l.est, auto: true, rate: l.rate ? String(l.rate) : '', gst: gstOf(l.id), disc: '', qty: '' }));
    }
    const p = prod(pid);
    const sg = p ? suggestRawMaterials(p.name, raws, { stock: inStock, lastRate }) : null;
    return sg ? sg.lines.map((l) => ({ product_id: l.product_id, share: l.share, est: l.estimated, auto: true, rate: l.rate ? String(l.rate) : '', gst: gstOf(l.product_id), disc: '', qty: '' })) : [{ ...EMPTY }];
  };
  /** Quantity of an automatic row: its share of (price to quote − margin) ÷ rate */
  const sized = (r: Raw, hd: Head): Raw => {
    if (!r.auto || !r.share) return r;
    const q = sizeByPrice(r.share, n(r.rate), 1, n(hd.price), MARGIN_PCT);
    return { ...r, qty: q > 0 ? r3s(q) : '' };
  };
  /** All three filled (product, quantity, price) → raw materials; otherwise none */
  const complete = (hd: Head) => !!hd.product_id && n(hd.qty) > 0 && n(hd.price) > 0;
  const changeHead = (patch: Partial<Head>) => {
    const hd = { ...h, ...patch };
    setH(hd);
    // editing: the bill's own rows stay while a box is being changed
    if (!complete(hd)) { if (!editing || patch.product_id !== undefined) setRows([]); return; }
    setRows((rs) => (patch.product_id !== undefined || !rs.length ? materialsFor(hd.product_id) : rs).map((r) => sized(r, hd)));
  };
  const chooseProduct = (pid: string) => changeHead({ product_id: pid });
  const changeQty = (v: string) => changeHead({ qty: v });
  const ready = complete(h) || (!!editing && !!h.product_id && n(h.qty) > 0 && rows.length > 0);

  const used = rows.filter((r) => r.product_id);
  const t = useMemo(() => calcJournal({ qty: n(h.qty), components: used.map((r) => ({ qty: n(r.qty), rate: n(r.rate) })) }), [h.qty, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // same raw material on two rows → added together for the stock check
  const needOf = (pid: string) => used.filter((r) => r.product_id === pid).reduce((s, r) => s + n(r.qty), 0);
  const isShort = (pid: string) => needOf(pid) > inStock(pid) + 1e-9;
  // Bill: overall discount before GST, then GST on each raw material at its own rate
  const bill = useMemo(() => calcMfgBill(used.map((r) => ({ amount: Math.round(n(r.qty) * n(r.rate) * 100) / 100, gst_rate: n(r.gst), disc_pct: n(r.disc) })), { type: disc.type, value: n(disc.value) }), [rows, disc]); // eslint-disable-line react-hooks/exhaustive-deps
  const discTooBig = disc.type === 'PCT' ? n(disc.value) > 100 : n(disc.value) > bill.subtotal + 1e-9;
  const costPerUnit = n(h.qty) > 0 ? Math.round((bill.taxable_value / n(h.qty)) * 100) / 100 : 0;
  const price = n(h.price);
  const hasPrice = h.price.trim() !== '' && price > 0;

  const setRow = (i: number, patch: Partial<Raw>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const pick = (i: number, pid: string) => { const r = rateOf(pid); setRow(i, { product_id: pid, rate: r.rate ? String(r.rate) : '', gst: gstOf(pid), disc: '', auto: false, per_unit: undefined, share: undefined, est: r.est }); };
  const reset = () => { setH(blank()); setRows([]); setDisc({ type: 'AMT', value: '' }); setErr(null); };
  const cancelEdit = () => { reset(); onCancelEdit(); };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!h.product_id) return setErr('Choose the product to make.');
    if (!(n(h.qty) > 0)) return setErr('Enter how much to make.');
    if (!hasPrice) return setErr('Enter the price to quote.');
    if (!used.length) return setErr('Add at least one raw material.');
    const bad = used.findIndex((r) => !(n(r.qty) > 0) || r.rate.trim() === '');
    if (bad >= 0) return setErr(`Raw material row ${bad + 1}: enter the quantity and the rate.`);
    const short = used.find((r) => isShort(r.product_id));
    const badDisc = used.findIndex((r) => n(r.disc) > 100);
    if (badDisc >= 0) return setErr(`Raw material row ${badDisc + 1}: discount cannot be more than 100%.`);
    if (discTooBig) return setErr(disc.type === 'PCT' ? 'Discount cannot be more than 100%.' : `Discount is more than the raw material cost ₹${money(bill.subtotal)}.`);
    if (short) { const p = prod(short.product_id); return setErr(`Not enough ${p?.name}: in stock ${qtyFmt(inStock(short.product_id))} ${p?.unit}, needed ${qtyFmt(needOf(short.product_id))} ${p?.unit}.`); }
    setSaving(true);
    try {
      const j = await api(editing ? `/api/manufacturing/journals/${editing.id}` : '/api/manufacturing/journals', {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify({
          date: h.date, product_id: Number(h.product_id), qty: n(h.qty), quote_total: price,
          components: used.map((r) => ({ product_id: Number(r.product_id), qty: n(r.qty), rate: n(r.rate), disc_pct: n(r.disc), gst_rate: n(r.gst) })),
          discount_type: disc.type, discount_value: n(disc.value),
        }),
      });
      reset();
      onSaved(j);
    } catch (ex: any) {
      setErr(ex.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel title={editing ? `Edit Production Bill ${editing.number}` : 'Production'} help="Choose the product to make, the quantity and the price to quote – the raw materials fill in automatically with quantity, rate and cost.">
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/40 sm:grid-cols-2 lg:grid-cols-[150px_160px_1fr_160px_170px]">
          <div><span className={lbl}>No.</span><input className={ctl} value={editing ? editing.number : opt?.next_number ?? 'MJ/…'} disabled readOnly /></div>
          <div><span className={lbl}>Date *</span><DateField className={ctl} value={h.date} max={todayLocal()} onChange={(v) => setH({ ...h, date: v })} required /></div>
          <div><span className={lbl}>Product to make *</span>
            <KeyboardSelect
              className={ctl}
              ariaLabel="Product to make"
              placeholder="Choose the product…"
              emptyText="No finished / semi-finished product yet – add one with New Product"
              value={h.product_id}
              onChange={chooseProduct}
              options={made.map((p) => ({ value: String(p.id), label: `${p.name} (${p.sku})` }))}
            /></div>
          <div><span className={lbl}>Quantity to make *{product ? ` (${product.unit})` : ''}</span>
            <input className={`${ctl} text-right tabular-nums`} inputMode="decimal" value={h.qty} placeholder="0" onChange={(e) => changeQty(dec(e.target.value))} required /></div>
          <div><span className={lbl}>Price to quote * (₹ total)</span>
            <input className={`${ctl} text-right tabular-nums`} inputMode="decimal" value={h.price} placeholder="0.00"
              onChange={(e) => changeHead({ price: dec(e.target.value, 2) })} aria-label="Price to quote" required /></div>
        </div>

        {ready && <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
          <table className="w-full min-w-[1240px] table-fixed text-sm">
            <colgroup>
              <col className="w-10" /><col /><col className="w-28" /><col className="w-36" /><col className="w-28" /><col className="w-36" /><col className="w-28" />
              <col className="w-28" /><col className="w-28" /><col className="w-24" /><col className="w-10" />
            </colgroup>
            <thead><tr className="border-b border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-slate-800">
              <th className={th}>#</th><th className={th}>Raw material</th><th className={`${th} text-right`}>In stock</th>
              <th className={`${th} text-right`}>Quantity used</th><th className={`${th} text-right`}>Stock left</th><th className={`${th} text-right`}>Rate</th><th className={`${th} text-right`}>Disc %</th>
              <th className={`${th} text-right`}>Amount</th><th className={`${th} text-right`}>GST %</th><th className={`${th} text-right`}>GST</th><th />
            </tr></thead>
            <tbody>
              {rows.map((r, i) => {
                const p = prod(r.product_id);
                const short = r.product_id && isShort(r.product_id);
                const b = bill.lines[used.indexOf(r)];
                return (
                  <tr key={i} className={`border-b border-slate-100 dark:border-slate-800 ${short ? 'bg-amber-50 dark:bg-amber-950/30' : ''}`}>
                    <td className="px-2 text-slate-500">{i + 1}</td>
                    <td className="px-2 py-1.5">
                      <KeyboardSelect
                        className={ctl}
                        ariaLabel={`Raw material ${i + 1}`}
                        placeholder="Choose raw material…"
                        value={r.product_id}
                        onChange={(v) => pick(i, v)}
                        options={rawGroups.flatMap(([g, ps]) => ps.map((x: any) => ({ value: String(x.id), label: `${x.name} (${x.sku})`, group: g })))}
                      />
                    </td>
                    <td className={`px-2 text-right tabular-nums ${short ? 'font-semibold text-amber-700 dark:text-amber-300' : 'text-slate-500 dark:text-slate-400'}`}>
                      {p ? `${qtyFmt(inStock(r.product_id))} ${p.unit}` : ''}</td>
                    <td className="px-2 py-1.5"><div className="relative">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-500">{p?.unit ?? ''}</span>
                      <input className={`${ctl} pl-11 text-right tabular-nums`} inputMode="decimal" value={r.qty} placeholder="0" disabled={!p} onChange={(e) => setRow(i, { qty: dec(e.target.value), auto: false })} aria-label={`Quantity ${i + 1}`} />
                    </div></td>
                    {/* stock left after this production = in stock − quantity used (all rows of this raw material together) */}
                    <td className={`px-2 text-right tabular-nums ${short ? 'font-semibold text-amber-700 dark:text-amber-300' : 'font-medium text-slate-700 dark:text-slate-200'}`}>
                      {p ? (short
                        ? <>Short {qtyFmt(Math.round((needOf(r.product_id) - inStock(r.product_id)) * 1000) / 1000)} {p.unit}</>
                        : <>{qtyFmt(Math.round((inStock(r.product_id) - needOf(r.product_id)) * 1000) / 1000)} {p.unit}</>) : ''}</td>
                    <td className="px-2 py-1.5"><div className="relative">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] leading-tight text-slate-500">
                        {p ? `₹/${p.unit}` : ''}{r.est && <span className="block text-amber-600 dark:text-amber-400" title="Typical market rate – not bought yet">est.</span>}</span>
                      <input className={`${ctl} pl-11 text-right tabular-nums`} inputMode="decimal" value={r.rate} placeholder="0.00" disabled={!p} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? sized({ ...x, rate: dec(e.target.value, 2), est: false }, h) : x)))} aria-label={`Rate ${i + 1}`} />
                    </div></td>
                    <td className="px-2 py-1.5"><div className="relative">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-500">%</span>
                      <input className={`${ctl} pl-7 text-right tabular-nums ${n(r.disc) > 100 ? 'border-amber-500' : ''}`} inputMode="decimal" value={r.disc} placeholder="0" disabled={!p} onChange={(e) => setRow(i, { disc: dec(e.target.value, 2) })} aria-label={`Discount % ${i + 1}`} />
                    </div></td>
                    <td className="px-2 text-right font-medium tabular-nums">
                      {p && b ? <>{money(b.net)}{b.line_discount > 0 && <span className="block text-[10px] font-normal text-slate-500">−{money(b.line_discount)}</span>}</> : ''}</td>
                    <td className="px-2 py-1.5">
                      <KeyboardSelect
                        className={`${ctl} text-right`}
                        ariaLabel={`GST % ${i + 1}`}
                        placeholder="18%"
                        disabled={!p}
                        value={r.gst}
                        onChange={(v) => setRow(i, { gst: v })}
                        options={MFG_GST_RATES.map((g) => ({ value: String(g), label: `${g}%` }))}
                      />
                    </td>
                    <td className="px-2 text-right tabular-nums text-slate-600 dark:text-slate-300">{p && b ? money(b.gst_amount) : ''}</td>
                    <td className="text-center">{rows.length > 1 && <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} className="rounded p-1 text-slate-400 hover:text-amber-600" aria-label={`Remove row ${i + 1}`}><Trash2 className="h-4 w-4" /></button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex flex-wrap items-start justify-between gap-3 p-3">
            <div className="space-y-1">
              <button type="button" className={btnLine} onClick={() => setRows([...rows, { ...EMPTY }])}><Plus className="h-3.5 w-3.5" /> Add raw material</button>
            </div>
            <dl className="min-w-[340px] space-y-1 text-sm">
              <div className="flex justify-between gap-6"><dt>Raw material cost</dt><dd className="tabular-nums">₹{money(bill.gross)}</dd></div>
              {bill.line_discount > 0 && <>
                <div className="flex justify-between gap-6"><dt>Less: item discounts</dt><dd className="tabular-nums">− ₹{money(bill.line_discount)}</dd></div>
                <div className="flex justify-between gap-6 font-medium"><dt>After item discounts</dt><dd className="tabular-nums">₹{money(bill.subtotal)}</dd></div>
              </>}
              <div className="flex items-center justify-between gap-3">
                <dt className="flex items-center gap-2">Overall discount
                  <span className="inline-flex overflow-hidden rounded border border-slate-300 text-xs dark:border-slate-700">
                    {(['AMT', 'PCT'] as const).map((k) => (
                      <button key={k} type="button" onClick={() => setDisc({ ...disc, type: k })}
                        className={`px-2 py-0.5 ${disc.type === k ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>{k === 'AMT' ? '₹' : '%'}</button>
                    ))}
                  </span>
                  <input className={`w-24 rounded border bg-white px-2 py-0.5 text-right text-sm tabular-nums dark:bg-slate-950 ${discTooBig ? 'border-amber-500' : 'border-slate-300 dark:border-slate-700'}`} inputMode="decimal"
                    value={disc.value} placeholder="0" onChange={(e) => setDisc({ ...disc, value: dec(e.target.value, 2) })} aria-label="Discount" />
                </dt>
                <dd className="tabular-nums">− ₹{money(bill.discount_amount)}</dd></div>
              <div className="flex justify-between gap-6 border-t border-slate-200 pt-1 font-semibold dark:border-slate-700"><dt>Taxable value</dt><dd className="tabular-nums">₹{money(bill.taxable_value)}</dd></div>
              {bill.slabs.filter((g) => g.rate > 0).map((g) => (
                <React.Fragment key={g.rate}>
                  <div className="flex justify-between gap-6 text-slate-600 dark:text-slate-300"><dt>CGST @ {g.rate / 2}% on ₹{money(g.taxable)}</dt><dd className="tabular-nums">₹{money(g.cgst)}</dd></div>
                  <div className="flex justify-between gap-6 text-slate-600 dark:text-slate-300"><dt>SGST @ {g.rate / 2}% on ₹{money(g.taxable)}</dt><dd className="tabular-nums">₹{money(g.sgst)}</dd></div>
                </React.Fragment>
              ))}
              <div className="flex justify-between gap-6 border-t border-slate-200 pt-1 text-base font-bold text-indigo-700 dark:border-slate-700 dark:text-indigo-300"><dt>Total (incl. GST)</dt><dd className="tabular-nums">₹{money(bill.total_amount)}</dd></div>
              <div className="flex justify-between gap-6"><dt>Cost per {product?.unit ?? 'unit'} ({qtyFmt(n(h.qty))} {product?.unit ?? ''}, before GST)</dt><dd className="tabular-nums">₹{money(costPerUnit)}</dd></div>
              <div className="flex justify-between gap-6"><dt>Price to quote</dt><dd className="tabular-nums">₹{money(price)}</dd></div>
            </dl>
          </div>
        </div>}

        {err && <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={reset} className={btnLine}>Clear</button>
          {editing && <button type="button" data-esc-back onClick={cancelEdit} title="Cancel edit (Esc)" className={btnLine}><X className="h-3.5 w-3.5" /> Cancel edit</button>}
          <button disabled={saving} className={btnMain}><Save className="h-4 w-4" /> {saving ? 'Saving…' : editing ? `Update ${editing.number}` : 'Save Production'}</button>
        </div>
      </form>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// 3B Production list
// ---------------------------------------------------------------------------
function ProductionList({ list, onView, onEdit, onDelete, editingId }: { list: any[]; onView: (id: number) => void; onEdit: (id: number) => void; onDelete: (j: any) => void; editingId?: number }) {
  const [q, setQ] = useState('');
  const rows = list.filter((j) => !q.trim() || `${j.number} ${j.product_name} ${j.sku}`.toLowerCase().includes(q.trim().toLowerCase()));
  const total = rows.reduce((s, j) => s + (j.total_amount ?? j.components_cost), 0);
  return (
    <Panel title="Production List" help="Everything made – product, quantity and the bill total with GST."
      right={<input className={`${ctl} w-56`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search no. / product" />}>
      {rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
          <Factory className="h-8 w-8 text-slate-300 dark:text-slate-600" />{list.length ? 'Nothing matches.' : 'Nothing made yet. Fill in Production above.'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="py-2 pr-3">No. / date</th><th className="py-2 pr-3">Product made</th><th className="py-2 pr-3 text-right">Quantity</th>
              <th className="py-2 pr-3 text-right">Raw materials</th><th className="py-2 pr-3 text-right">Total (incl. GST)</th><th className="py-2 pr-3 text-right">Cost / unit</th><th className="py-2 pr-3 text-right">Price quoted</th><th />
            </tr></thead>
            <tbody>
              {rows.map((j) => (
                <tr key={j.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                  <td className="py-2 pr-3"><div className="font-semibold">{j.number}</div><div className="text-xs text-slate-500 dark:text-slate-400">{dmy(j.date)}{j.created_by ? ` · ${j.created_by}` : ''}</div></td>
                  <td className="py-2 pr-3"><div>{j.product_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{j.sku}</div></td>
                  <td className="py-2 pr-3 text-right tabular-nums">{qtyFmt(j.qty)} {j.unit}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{j.components}</td>
                  <td className="py-2 pr-3 text-right font-semibold tabular-nums">₹{money(j.total_amount ?? j.components_cost)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">₹{money(j.rate)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{j.quote_total != null ? `₹${money(j.quote_total)}` : '—'}</td>
                  <td className="py-2 text-right"><div className="inline-flex gap-1.5">
                    <button type="button" className={btnLine} onClick={() => onView(j.id)}><Eye className="h-3.5 w-3.5" /> View</button>
                    <button type="button" className={`${btnLine} ${editingId === j.id ? 'border-indigo-500 text-indigo-600 dark:text-indigo-300' : ''}`} onClick={() => onEdit(j.id)}><Pencil className="h-3.5 w-3.5" /> Edit</button>
                    <button type="button" className={`${btnLine} hover:border-amber-400 hover:text-amber-700 dark:hover:text-amber-300`} onClick={() => onDelete(j)} aria-label={`Delete ${j.number}`}><Trash2 className="h-3.5 w-3.5" /> Delete</button>
                  </div></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="font-semibold"><td className="pt-2" colSpan={4}>{rows.length} production{rows.length === 1 ? '' : 's'}</td><td className="pt-2 pr-3 text-right tabular-nums">₹{money(total)}</td><td colSpan={3} /></tr></tfoot>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Printable production slip
// ---------------------------------------------------------------------------
const dth = 'border border-slate-300 px-2 py-1 text-left text-xs font-semibold';
const dtd = 'border border-slate-300 px-2 py-1 text-sm';

function ProductionView({ id, onClose }: { id: number; onClose: () => void }) {
  const [j, setJ] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/manufacturing/journals/${id}`).then(setJ).catch((e) => setErr(e.message)); }, [id]);
  // a raw material taken from two stores is saved as two lines – show it once
  const lines = useMemo(() => {
    const m = new Map<number, any>();
    for (const c of j?.components ?? []) {
      const x = m.get(c.product_id);
      if (x) for (const k of ['qty', 'amount', 'line_discount', 'discount', 'taxable', 'cgst', 'sgst', 'gst_amount']) x[k] = Math.round(((x[k] ?? 0) + (c[k] ?? 0)) * 1000) / 1000;
      else m.set(c.product_id, { ...c, taxable: c.taxable ?? c.amount });
    }
    return [...m.values()];
  }, [j]);
  // GST summary by rate
  const slabs = useMemo(() => {
    const m = new Map<number, { taxable: number; cgst: number; sgst: number }>();
    for (const l of lines) {
      const x = m.get(l.gst_rate ?? 0) ?? { taxable: 0, cgst: 0, sgst: 0 };
      m.set(l.gst_rate ?? 0, { taxable: x.taxable + l.taxable, cgst: x.cgst + (l.cgst ?? 0), sgst: x.sgst + (l.sgst ?? 0) });
    }
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [lines]);
  const anyDisc = lines.some((l) => l.discount > 0 || l.line_discount > 0);
  const [sharing, setSharing] = useState(false);
  /** The bill as a message – WhatsApp gets *bold*, e-mail plain text */
  const message = (wa: boolean) => {
    if (!j) return '';
    const b = (s: string) => (wa ? `*${s}*` : s);
    const total = j.total_amount ?? j.components_cost;
    const out = [
      b(`PRODUCTION BILL – ${j.number}`),
      `Date: ${dmy(j.date)}`,
      `Product: ${j.product_name} (${j.sku}) – ${qtyFmt(j.qty)} ${j.unit}`,
      ...(j.quote_total != null ? [`Price quoted: ₹${money(j.quote_total)}`] : []),
      '',
      b('Raw materials'),
      ...lines.map((c, i) => {
        const d = (c.line_discount || 0) + (c.discount || 0);
        return `${i + 1}. ${c.product_name} – ${qtyFmt(c.qty)} ${c.unit} × ₹${money(c.rate)} = ₹${money(c.amount)}${d ? `, disc ₹${money(d)}` : ''}, GST ${c.gst_rate ?? 0}% ₹${money(c.gst_amount ?? 0)} → ₹${money(c.taxable + (c.gst_amount ?? 0))}`;
      }),
      '',
      `Raw material cost: ₹${money(j.components_cost)}`,
      ...(j.line_discount > 0 ? [`Item discounts: −₹${money(j.line_discount)}`] : []),
      ...(j.discount_amount > 0 ? [`Overall discount${j.discount_type === 'PCT' ? ` (${j.discount_value}%)` : ''}: −₹${money(j.discount_amount)}`] : []),
      `Taxable value: ₹${money(j.taxable_value ?? j.components_cost)}`,
      ...slabs.filter(([r]) => r > 0).map(([r, g]) => `GST ${r}%: CGST ₹${money(g.cgst)} + SGST ₹${money(g.sgst)}`),
      b(`Total (incl. GST): ₹${money(total)}`),
      `(${inWords(total)})`,
      `Cost per ${j.unit} (before GST): ₹${money(j.rate)}`,
      '',
      `Prepared by ${j.created_by ?? '—'}`,
    ];
    return out.join('\n');
  };
  return (
    <DocModal title="Production bill" onClose={onClose} actions={j ? <ShareButton sharing={sharing} onClick={() => setSharing((x) => !x)} /> : null}>
      {j && sharing && <SharePanel subject={`Production Bill ${j.number} – ${j.product_name} (${qtyFmt(j.qty)} ${j.unit})`} whatsappText={message(true)} emailText={message(false)} onClose={() => setSharing(false)} />}
      {err && <p className="m-5 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{err}</p>}
      {!j && !err && <p className="p-5 text-sm text-slate-500">Loading…</p>}
      {j && !sharing && (
        <div className="space-y-4 p-6 text-sm">
          <div className="text-center">
            <div className="text-lg font-bold tracking-wide">PRODUCTION BILL</div>
            <div className="text-xs text-slate-500">Raw materials used to make the product · GST: CGST + SGST</div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded border border-slate-300 p-3">
              <div className="text-xs font-semibold uppercase text-slate-500">Product made</div>
              <div className="font-semibold">{j.product_name} <span className="font-normal text-slate-500">({j.sku})</span></div>
              <div>Quantity: <strong>{qtyFmt(j.qty)} {j.unit}</strong></div>
              {j.quote_total != null && <div>Price quoted: <strong>₹{money(j.quote_total)}</strong></div>}
            </div>
            <div className="rounded border border-slate-300 p-3">
              <div className="grid grid-cols-[110px_1fr] gap-y-0.5">
                <span className="text-slate-500">Bill No.</span><strong>{j.number}</strong>
                <span className="text-slate-500">Bill Date</span><span>{dmy(j.date)}</span>
                <span className="text-slate-500">Prepared by</span><span>{j.created_by ?? '—'}</span>
              </div>
            </div>
          </div>
          <table className="w-full border-collapse">
            <thead className="bg-slate-100"><tr>
              <th className={dth}>#</th><th className={dth}>Raw material</th><th className={dth}>HSN</th><th className={`${dth} text-right`}>Qty</th><th className={dth}>Unit</th>
              <th className={`${dth} text-right`}>Rate</th><th className={`${dth} text-right`}>Amount</th>{anyDisc && <th className={`${dth} text-right`}>Disc</th>}
              <th className={`${dth} text-right`}>Taxable</th><th className={`${dth} text-right`}>GST %</th><th className={`${dth} text-right`}>GST</th><th className={`${dth} text-right`}>Total</th>
            </tr></thead>
            <tbody>{lines.map((c, i) => (
              <tr key={c.product_id}>
                <td className={dtd}>{i + 1}</td>
                <td className={dtd}><div className="font-medium">{c.product_name}</div><div className="text-xs text-slate-500">{c.sku}</div></td>
                <td className={dtd}>{c.hsn_code || ''}</td>
                <td className={`${dtd} text-right`}>{qtyFmt(c.qty)}</td><td className={dtd}>{c.unit}</td>
                <td className={`${dtd} text-right`}>{money(c.rate)}</td><td className={`${dtd} text-right`}>{money(c.amount)}</td>
                {anyDisc && <td className={`${dtd} text-right`}>{(c.line_discount || 0) + (c.discount || 0) ? <>{money((c.line_discount || 0) + (c.discount || 0))}{c.disc_pct ? <span className="block text-[10px] text-slate-500">{c.disc_pct}% item</span> : null}</> : ''}</td>}
                <td className={`${dtd} text-right`}>{money(c.taxable)}</td><td className={`${dtd} text-right`}>{c.gst_rate ?? 0}</td>
                <td className={`${dtd} text-right`}>{money(c.gst_amount ?? 0)}</td><td className={`${dtd} text-right`}>{money(c.taxable + (c.gst_amount ?? 0))}</td>
              </tr>
            ))}</tbody>
          </table>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-3">
              <table className="w-full border-collapse text-xs">
                <thead className="bg-slate-100"><tr>
                  <th className={dth}>GST %</th><th className={`${dth} text-right`}>Taxable</th><th className={`${dth} text-right`}>CGST</th><th className={`${dth} text-right`}>SGST</th><th className={`${dth} text-right`}>Total GST</th>
                </tr></thead>
                <tbody>{slabs.map(([rate, g]) => (
                  <tr key={rate}><td className={dtd}>{rate}%</td><td className={`${dtd} text-right`}>{money(g.taxable)}</td>
                    <td className={`${dtd} text-right`}>{money(g.cgst)} <span className="text-slate-500">@{rate / 2}%</span></td>
                    <td className={`${dtd} text-right`}>{money(g.sgst)} <span className="text-slate-500">@{rate / 2}%</span></td>
                    <td className={`${dtd} text-right`}>{money(g.cgst + g.sgst)}</td></tr>
                ))}</tbody>
              </table>
              <div className="rounded border border-slate-300 p-3"><span className="text-xs font-semibold uppercase text-slate-500">Amount in words</span><div className="font-medium">{inWords(j.total_amount ?? j.components_cost)}</div></div>
            </div>
            <table className="h-fit w-full border-collapse text-sm">
              <tbody>
                <tr><td className={dtd}>Raw material cost</td><td className={`${dtd} text-right`}>{money(j.components_cost)}</td></tr>
                {j.line_discount > 0 && <tr><td className={dtd}>Item discounts</td><td className={`${dtd} text-right`}>−{money(j.line_discount)}</td></tr>}
                {j.discount_amount > 0 && <tr><td className={dtd}>Overall discount{j.discount_type === 'PCT' ? ` (${j.discount_value}%)` : ''}</td><td className={`${dtd} text-right`}>−{money(j.discount_amount)}</td></tr>}
                <tr><td className={dtd}>Taxable value</td><td className={`${dtd} text-right`}>{money(j.taxable_value ?? j.components_cost)}</td></tr>
                <tr><td className={dtd}>CGST</td><td className={`${dtd} text-right`}>{money(j.cgst ?? 0)}</td></tr>
                <tr><td className={dtd}>SGST</td><td className={`${dtd} text-right`}>{money(j.sgst ?? 0)}</td></tr>
                <tr className="bg-slate-100"><td className={`${dtd} font-bold`}>Total (incl. GST)</td><td className={`${dtd} text-right text-base font-bold`}>₹{money(j.total_amount ?? j.components_cost)}</td></tr>
                <tr><td className={dtd}>Cost per {j.unit} (before GST)</td><td className={`${dtd} text-right`}>₹{money(j.rate)}</td></tr>
              </tbody>
            </table>
          </div>
          <div className="flex justify-between pt-8 text-xs text-slate-500"><span>Prepared by</span><span>Authorised signatory</span></div>
        </div>
      )}
    </DocModal>
  );
}

// ---------------------------------------------------------------------------
// Delete confirmation
// ---------------------------------------------------------------------------
function DeleteBill({ bill, onClose, onDeleted }: { bill: any; onClose: () => void; onDeleted: (number: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const del = async () => {
    setBusy(true); setErr(null);
    try { const r = await api(`/api/manufacturing/journals/${bill.id}`, { method: 'DELETE' }); onDeleted(r.deleted); }
    catch (ex: any) { setErr(ex.message); setBusy(false); }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="w-full max-w-md space-y-4 rounded-xl bg-white p-6 shadow-2xl dark:bg-slate-900">
        <div className="flex items-start gap-3">
          <div className="rounded-full bg-amber-100 p-2 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"><Trash2 className="h-5 w-5" /></div>
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">Delete {bill.number}?</h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {qtyFmt(bill.qty)} {bill.unit} {bill.product_name} will be taken out of stock and its raw materials put back.
              The next bill will use the number <strong>{bill.number}</strong> again.
            </p>
          </div>
        </div>
        {err && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Cancel</button>
          <button type="button" disabled={busy} onClick={del} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50">
            <Trash2 className="h-4 w-4" /> {busy ? 'Deleting…' : 'Delete bill'}
          </button>
        </div>
      </div>
    </div>
  );
}
