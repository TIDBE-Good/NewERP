/**
 * Purchase entry maths – shared by the screen (live totals) and the server (saved totals),
 * so both always show the same numbers.
 */
export const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export type CalcLineInput = {
  qty: number;
  rate: number;
  gst_rate: number;
  disc_pct?: number;
  /** Discount amount for the line. When given it is used instead of disc_pct. */
  disc_amt?: number | null;
};

export type CalcInput = {
  lines: CalcLineInput[];
  inter_state: boolean;
  cess?: number;
  /** Bill-level discount (amount). */
  discount?: number;
  freight?: number;
  /** Income-tax TCS amount. */
  tcs?: number;
  /** Round-off typed by hand. Leave out (or null) for the automatic round-off to the nearest rupee. */
  round_off?: number | null;
};

/** Largest round-off (either way) that can be typed by hand. */
export const MAX_ROUND_OFF = 10;

export function calcLine(l: CalcLineInput, interState: boolean) {
  const gross = r2((l.qty || 0) * (l.rate || 0));
  const disc_amt = r2(l.disc_amt != null && !Number.isNaN(l.disc_amt) ? l.disc_amt : (gross * (l.disc_pct || 0)) / 100);
  const taxable = r2(gross - disc_amt);
  const tax = r2((taxable * (l.gst_rate || 0)) / 100);
  const cgst = interState ? 0 : r2(tax / 2);
  const sgst = interState ? 0 : r2(tax - cgst);
  const igst = interState ? tax : 0;
  return { gross, disc_amt, taxable, cgst, sgst, igst, tax };
}

export function calcPurchase(input: CalcInput) {
  const lines = input.lines.map((l) => calcLine(l, input.inter_state));
  const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => r2(lines.reduce((s, l) => s + l[k], 0));
  const taxable_amount = sum('taxable');
  const cgst = sum('cgst');
  const sgst = sum('sgst');
  const igst = sum('igst');
  const cess = r2(input.cess || 0);
  const discount = r2(input.discount || 0);
  const freight = r2(input.freight || 0);
  const tcs = r2(input.tcs || 0);
  const before_round = r2(taxable_amount + cgst + sgst + igst + cess + freight - discount);
  const manual = input.round_off != null && !Number.isNaN(input.round_off);
  const round_off = manual ? r2(input.round_off as number) : r2(Math.round(before_round) - before_round);
  const invoice_value = r2(before_round + round_off);
  const net_payable = r2(invoice_value + tcs);
  return { lines, taxable_amount, cgst, sgst, igst, cess, discount, freight, round_off, invoice_value, tcs, net_payable, before_round };
}
