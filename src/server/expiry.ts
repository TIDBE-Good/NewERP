import type { Db } from './db.js';
import { listBatches } from './sales.js';

/**
 * Shortest expiry – stock that expires soonest, per product.
 * Batches come from the purchase entries (qty received minus qty sold, see listBatches).
 * Levels: EXPIRED (on/before today) · NEAR (within 30 days) · SOON (within 90 days) · SAFE (later).
 */
export type ExpiryLevel = 'EXPIRED' | 'NEAR' | 'SOON' | 'SAFE';
export const EXPIRY_LIMITS = { NEAR: 30, SOON: 90 } as const;

const localToday = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

export function expiryLevel(daysLeft: number): ExpiryLevel {
  if (daysLeft <= 0) return 'EXPIRED';
  if (daysLeft <= EXPIRY_LIMITS.NEAR) return 'NEAR';
  if (daysLeft <= EXPIRY_LIMITS.SOON) return 'SOON';
  return 'SAFE';
}

export function shortestExpiry(db: Db) {
  const today = localToday();
  const products = new Map<number, any>(
    (db.prepare(`SELECT id, sku, name, unit, category FROM products`).all() as any[]).map((p) => [p.id, p]),
  );
  // latest bill (supplier + entry number) for each product + batch
  const lastBill = db.prepare(
    `SELECT e.number AS entry_number, e.date AS bill_date, v.name AS vendor_name
     FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id JOIN vendors v ON v.id = e.vendor_id
     WHERE l.product_id = ? AND COALESCE(l.batch_no, '') = ? ORDER BY e.date DESC, e.id DESC LIMIT 1`,
  );

  const byProduct = new Map<number, any[]>();
  for (const b of listBatches(db) as any[]) {
    if (!b.expiry_date || !(b.qty_left > 0)) continue;
    const days = daysBetween(today, b.expiry_date);
    const bill = lastBill.get(b.product_id, b.batch_no) as any;
    const row = {
      batch_no: b.batch_no, expiry_date: b.expiry_date, days_left: days, level: expiryLevel(days),
      qty_left: b.qty_left, vendor_name: bill?.vendor_name ?? '', entry_number: bill?.entry_number ?? '', bill_date: bill?.bill_date ?? '',
    };
    if (!byProduct.has(b.product_id)) byProduct.set(b.product_id, []);
    byProduct.get(b.product_id)!.push(row);
  }

  const list = [...byProduct.entries()].map(([pid, batches]) => {
    batches.sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
    const p = products.get(pid) ?? { sku: '', name: `#${pid}`, unit: '' };
    return {
      product_id: pid, sku: p.sku, name: p.name, unit: p.unit, category: p.category,
      shortest: batches[0],
      batches,
      qty_with_expiry: Math.round(batches.reduce((s, b) => s + b.qty_left, 0) * 1000) / 1000,
    };
  }).sort((a, b) => a.shortest.expiry_date.localeCompare(b.shortest.expiry_date) || a.name.localeCompare(b.name));

  const counts = { EXPIRED: 0, NEAR: 0, SOON: 0, SAFE: 0 } as Record<ExpiryLevel, number>;
  for (const p of list) counts[p.shortest.level as ExpiryLevel] += 1;
  return { today, limits: EXPIRY_LIMITS, counts, products: list };
}
