/**
 * Manufacturing journal maths – shared by the screen (live totals) and the server (saved totals).
 *  effective cost = components + additional costs
 *  each by-product / scrap takes its % of the effective cost
 *  the rest is the main product's cost → effective rate per unit
 */
const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function calcJournal<
  C extends { qty: number; rate: number },
  B extends { qty: number; cost_pct: number },
  K extends { pct?: number | null; amount?: number | null },
>(input: { qty: number; components: C[]; byproducts?: B[]; costs?: K[] }) {
  const components = input.components.map((c) => ({ ...c, amount: round2((c.qty || 0) * (c.rate || 0)) }));
  const components_cost = round2(components.reduce((s, c) => s + c.amount, 0));
  const costs = (input.costs ?? []).map((c) => ({
    ...c, amount: c.pct != null && c.pct !== 0 ? round2((components_cost * c.pct) / 100) : round2(c.amount ?? 0),
  }));
  const additional_cost = round2(costs.reduce((s, c) => s + c.amount, 0));
  const effective_cost = round2(components_cost + additional_cost);
  const byproducts = (input.byproducts ?? []).map((b) => {
    const amount = round2((effective_cost * (b.cost_pct || 0)) / 100);
    return { ...b, amount, rate: b.qty > 0 ? round2(amount / b.qty) : 0 };
  });
  const byproduct_cost = round2(byproducts.reduce((s, b) => s + b.amount, 0));
  const primary_cost = round2(effective_cost - byproduct_cost);
  const rate = input.qty > 0 ? round2(primary_cost / input.qty) : 0;
  return { components, components_cost, costs, additional_cost, effective_cost, byproducts, byproduct_cost, primary_cost, rate };
}

/** GST rates a raw material can carry */
export const MFG_GST_RATES = [0, 5, 12, 18, 28] as const;

export type MfgDiscount = { type: 'PCT' | 'AMT'; value: number };

/**
 * Production bill: amount (qty × rate) per raw material → its own discount (disc_pct) → overall discount → taxable → GST.
 * The overall discount is taken BEFORE GST: it is shared out over the lines in proportion to their
 * amount (the last line takes the paise left over), then GST is worked out on each line's taxable
 * value at that line's own rate (CGST = SGST = half).
 */
export function calcMfgBill<L extends { amount: number; gst_rate: number; disc_pct?: number | null }>(lines0: L[], discount?: MfgDiscount | null) {
  // each line's own discount first: net = amount − amount × disc %
  const lines = lines0.map((l) => {
    const pct = Math.min(Math.max(Number(l.disc_pct) || 0, 0), 100);
    const line_discount = round2(((l.amount || 0) * pct) / 100);
    return { ...l, disc_pct: pct, line_discount, net: round2((l.amount || 0) - line_discount) };
  });
  const gross = round2(lines.reduce((s, l) => s + (l.amount || 0), 0));
  const line_discount = round2(lines.reduce((s, l) => s + l.line_discount, 0));
  /** raw material cost after the line discounts – the overall discount is taken on this */
  const subtotal = round2(gross - line_discount);
  const v = Math.max(0, Number(discount?.value) || 0);
  const discount_amount = subtotal <= 0 ? 0 : discount?.type === 'PCT' ? round2((subtotal * Math.min(v, 100)) / 100) : round2(Math.min(v, subtotal));
  let given = 0;
  const lastWithAmount = lines.reduce((k, l, i) => (l.net > 0 ? i : k), -1);
  const out = lines.map((l, i) => {
    const disc = i === lastWithAmount ? round2(discount_amount - given) : subtotal > 0 ? round2((l.net / subtotal) * discount_amount) : 0;
    given = round2(given + disc);
    const taxable = round2(l.net - disc);
    const gst = round2((taxable * (l.gst_rate || 0)) / 100);
    const cgst = round2(gst / 2);
    return { ...l, discount: disc, taxable, gst_amount: gst, cgst, sgst: round2(gst - cgst) };
  });
  const sum = (k: 'taxable' | 'gst_amount' | 'cgst' | 'sgst') => round2(out.reduce((s, l) => s + l[k], 0));
  const taxable_value = sum('taxable');
  const cgst = sum('cgst');
  const sgst = sum('sgst');
  const gst_amount = round2(cgst + sgst);
  // GST summary by rate
  const slabs = [...new Set(out.map((l) => l.gst_rate || 0))].sort((a, b) => a - b).map((rate) => {
    const ls = out.filter((l) => (l.gst_rate || 0) === rate);
    const s = (k: 'taxable' | 'cgst' | 'sgst') => round2(ls.reduce((t, l) => t + l[k], 0));
    return { rate, taxable: s('taxable'), cgst: s('cgst'), sgst: s('sgst'), gst: round2(s('cgst') + s('sgst')) };
  });
  return { lines: out, gross, line_discount, subtotal, discount_amount, taxable_value, cgst, sgst, gst_amount, total_amount: round2(taxable_value + gst_amount), slabs };
}
