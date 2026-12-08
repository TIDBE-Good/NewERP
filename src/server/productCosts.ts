import type { Db } from './db.js';
import { round2 } from './validators.js';

/**
 * Product buying cost comparison.
 * Every purchase of a product is compared with the LOWEST rate ever paid for it (rate after discount, before GST):
 *   BEST     – at the lowest rate (within 2%)
 *   BETTER   – up to 10% above the lowest
 *   AVERAGE  – up to 25% above the lowest
 *   HIGH     – more than 25% above the lowest
 */
export type CostTier = 'BEST' | 'BETTER' | 'AVERAGE' | 'HIGH';
export const TIER_LIMITS = { BEST: 2, BETTER: 10, AVERAGE: 25 } as const;
const TIER_RANK: Record<CostTier, number> = { BEST: 0, BETTER: 1, AVERAGE: 2, HIGH: 3 };

export function tierFor(rate: number, best: number): CostTier {
  if (best <= 0) return 'BEST';
  const above = ((rate - best) / best) * 100;
  if (above <= TIER_LIMITS.BEST) return 'BEST';
  if (above <= TIER_LIMITS.BETTER) return 'BETTER';
  if (above <= TIER_LIMITS.AVERAGE) return 'AVERAGE';
  return 'HIGH';
}

export function productCosts(db: Db) {
  const rows = db.prepare(
    `SELECT l.id AS line_id, l.entry_id, l.product_id, l.qty, l.unit, l.taxable,
            e.number AS entry_number, e.date, e.invoice_no, v.id AS vendor_id, v.name AS vendor_name,
            p.sku, p.name AS product_name, p.category
     FROM purchase_entry_lines l
     JOIN purchase_entries e ON e.id = l.entry_id
     JOIN vendors v ON v.id = e.vendor_id
     JOIN products p ON p.id = l.product_id
     WHERE l.qty > 0
     ORDER BY e.date, e.id, l.line_no`,
  ).all() as any[];

  const byProduct = new Map<number, any[]>();
  for (const r of rows) {
    r.rate = round2(r.taxable / r.qty);
    if (!byProduct.has(r.product_id)) byProduct.set(r.product_id, []);
    byProduct.get(r.product_id)!.push(r);
  }

  const billTier = new Map<number, CostTier>();
  const products = [...byProduct.values()].map((list) => {
    const rates = list.map((x) => x.rate);
    const best = Math.min(...rates);
    const high = Math.max(...rates);
    const qty = list.reduce((s, x) => s + x.qty, 0);
    const avg = qty ? round2(list.reduce((s, x) => s + x.taxable, 0) / qty) : 0; // weighted by quantity
    const purchases = list.map((x) => {
      const tier = tierFor(x.rate, best);
      const prev = billTier.get(x.entry_id);
      if (!prev || TIER_RANK[tier] > TIER_RANK[prev]) billTier.set(x.entry_id, tier);
      return {
        line_id: x.line_id, entry_id: x.entry_id, entry_number: x.entry_number, date: x.date, invoice_no: x.invoice_no,
        vendor_id: x.vendor_id, vendor_name: x.vendor_name, qty: x.qty, unit: x.unit, rate: x.rate, tier,
        above_best_pct: best > 0 ? round2(((x.rate - best) / best) * 100) : 0,
        extra_paid: round2((x.rate - best) * x.qty),
      };
    }).reverse(); // newest first
    const last = purchases[0];
    const bestBuy = purchases.find((p) => p.rate === best)!;
    // Cheapest supplier on average for this product
    const vend = new Map<number, { vendor_id: number; vendor_name: string; qty: number; value: number; count: number }>();
    for (const x of list) {
      const v = vend.get(x.vendor_id) ?? { vendor_id: x.vendor_id, vendor_name: x.vendor_name, qty: 0, value: 0, count: 0 };
      v.qty += x.qty; v.value += x.taxable; v.count += 1;
      vend.set(x.vendor_id, v);
    }
    const vendors = [...vend.values()]
      .map((v) => ({ vendor_id: v.vendor_id, vendor_name: v.vendor_name, purchases: v.count, avg_rate: round2(v.value / v.qty), tier: tierFor(v.value / v.qty, best) }))
      .sort((a, b) => a.avg_rate - b.avg_rate);
    return {
      product_id: list[0].product_id, sku: list[0].sku, name: list[0].product_name, category: list[0].category, unit: last.unit,
      purchases_count: list.length, total_qty: round2(qty),
      best_rate: best, best_vendor: bestBuy.vendor_name, best_date: bestBuy.date,
      high_rate: high, avg_rate: avg, avg_tier: tierFor(avg, best),
      last_rate: last.rate, last_tier: last.tier, last_vendor: last.vendor_name, last_date: last.date,
      extra_paid: round2(purchases.reduce((s, p) => s + p.extra_paid, 0)),
      vendors, purchases,
    };
  }).sort((a, b) => TIER_RANK[b.last_tier as CostTier] - TIER_RANK[a.last_tier as CostTier] || b.extra_paid - a.extra_paid || a.name.localeCompare(b.name));

  return {
    limits: TIER_LIMITS,
    products,
    bills: Object.fromEntries(billTier),
    counts: products.reduce((c, p) => { c[p.last_tier as CostTier] += 1; return c; }, { BEST: 0, BETTER: 0, AVERAGE: 0, HIGH: 0 } as Record<CostTier, number>),
    extra_paid: round2(products.reduce((s, p) => s + p.extra_paid, 0)),
  };
}
