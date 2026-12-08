export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Validates 15-char Indian GSTIN format and mod-36 checksum. */
export function validateGstin(gstin: string): { valid: boolean; reason?: string; stateCode?: string } {
  const g = gstin.trim().toUpperCase();
  if (!GSTIN_REGEX.test(g)) {
    return { valid: false, reason: 'GSTIN must match 15-character format (e.g. 27AABCU9603R1ZM).' };
  }
  let factor = 2;
  let sum = 0;
  for (let i = 13; i >= 0; i--) {
    const codePoint = GSTIN_CHARS.indexOf(g[i]);
    const digit = factor * codePoint;
    factor = factor === 2 ? 1 : 2;
    sum += Math.floor(digit / 36) + (digit % 36);
  }
  const checkCodePoint = (36 - (sum % 36)) % 36;
  const expected = GSTIN_CHARS[checkCodePoint];
  if (g[14] !== expected) {
    return { valid: false, reason: `Invalid GSTIN checksum (expected ${expected}, got ${g[14]}).` };
  }
  return { valid: true, stateCode: g.slice(0, 2) };
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function calcLineTotals(qty: number, rate: number, gstRate: number, interState: boolean) {
  const taxable = round2(qty * rate);
  const tax = round2((taxable * gstRate) / 100);
  const cgst = interState ? 0 : round2(tax / 2);
  const sgst = interState ? 0 : round2(tax - cgst);
  const igst = interState ? tax : 0;
  const total = round2(taxable + tax);
  return { taxable, cgst, sgst, igst, tax, total };
}

/** Indian financial year label (April–March), e.g. 2026-12-03 -> "26-27". */
export function fyLabel(dateStr: string): string {
  const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const start = m >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}
