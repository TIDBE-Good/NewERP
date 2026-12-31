/**
 * Expiry is kept as a MONTH (shown mm/yyyy, like on medicine and food packs).
 * It is saved as the last day of that month, so "12/2027" = good until 31 Dec 2027,
 * and every expiry check (expired / days left) keeps working on plain dates.
 */

/** yyyy-mm or yyyy-mm-dd → last day of that month (yyyy-mm-dd); anything else → null */
export function endOfMonth(s?: string | null): string | null {
  const m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}`;
}

/** yyyy-mm-dd (or yyyy-mm) → mm/yyyy for showing an expiry */
export function expiryText(s?: string | null): string {
  const m = /^(\d{4})-(\d{2})/.exec(String(s ?? ''));
  return m ? `${m[2]}/${m[1]}` : '';
}

/** SQL that moves a stored expiry date to the last day of its month */
export const SQL_END_OF_MONTH = (col: string) => `date(${col}, 'start of month', '+1 month', '-1 day')`;
