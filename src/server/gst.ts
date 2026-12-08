import type { Db } from './db.js';
import { AppError, round2, todayISO } from './validators.js';

/**
 * Monthly GST report, built live from the saved bills:
 *  - Output GST  = tax charged on sales invoices (by invoice date)
 *  - Input GST   = tax paid on purchase entries (by the supplier's bill date) – input tax credit (ITC)
 *  - Reverse-charge purchases: the tax is also payable by us (in cash), and claimable as ITC
 *  - Set-off of ITC against output tax in the legal order:
 *      IGST credit → IGST, then CGST, then SGST
 *      CGST credit → CGST, then IGST
 *      SGST credit → SGST, then IGST
 *  - What is left is "Tax to pay in cash"; unused credit is carried forward.
 */

type Heads = { igst: number; cgst: number; sgst: number; cess: number };
const zero = (): Heads => ({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
const r = (h: Heads): Heads => ({ igst: round2(h.igst), cgst: round2(h.cgst), sgst: round2(h.sgst), cess: round2(h.cess) });

function checkMonth(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError(400, 'INVALID_MONTH', 'Choose a month (YYYY-MM).');
}

/** Months that have at least one sale or purchase, newest first (current month always included). */
export function gstMonths(db: Db): string[] {
  const rows = db.prepare(
    `SELECT DISTINCT m FROM (
       SELECT substr(date, 1, 7) AS m FROM sales_invoices
       UNION SELECT substr(invoice_date, 1, 7) FROM purchase_entries
       UNION SELECT substr(date, 1, 7) FROM sales_returns WHERE gst_bill = 1
     ) WHERE m IS NOT NULL ORDER BY m DESC`,
  ).all() as Array<{ m: string }>;
  const months = rows.map((x) => x.m);
  const now = todayISO().slice(0, 7);
  if (!months.includes(now)) months.unshift(now);
  return months.sort().reverse();
}

/** Use ITC against the liability in the legal order. Mutates neither input. */
function setOff(liability: Heads, credit: Heads) {
  const due = { ...liability };
  const left = { ...credit };
  const used = { igst_igst: 0, igst_cgst: 0, igst_sgst: 0, cgst_cgst: 0, cgst_igst: 0, sgst_sgst: 0, sgst_igst: 0, cess_cess: 0 };
  const take = (from: keyof Heads, to: keyof Heads, key: keyof typeof used) => {
    const amt = Math.min(left[from], due[to]);
    if (amt <= 0) return;
    left[from] -= amt; due[to] -= amt; used[key] += amt;
  };
  take('igst', 'igst', 'igst_igst');
  take('igst', 'cgst', 'igst_cgst');
  take('igst', 'sgst', 'igst_sgst');
  take('cgst', 'cgst', 'cgst_cgst');
  take('cgst', 'igst', 'cgst_igst');
  take('sgst', 'sgst', 'sgst_sgst');
  take('sgst', 'igst', 'sgst_igst');
  take('cess', 'cess', 'cess_cess');
  const usedR = Object.fromEntries(Object.entries(used).map(([k, v]) => [k, round2(v)])) as typeof used;
  return { cash: r(due), carry_forward: r(left), used: usedR };
}

export function gstReport(db: Db, month: string) {
  checkMonth(month);

  // ---------- Outward supplies (sales) ----------
  const sales = db.prepare(
    `SELECT s.id, s.number, s.date, s.invoice_type, s.taxable_amount, s.cgst, s.sgst, s.igst, s.cess, s.invoice_value, s.net_receivable,
            c.name AS party, COALESCE(NULLIF(s.bill_gstin, ''), c.gstin, '') AS gstin, c.state_code
     FROM sales_invoices s JOIN customers c ON c.id = s.customer_id
     WHERE substr(s.date, 1, 7) = ? AND COALESCE(s.gst_bill, 1) = 1 ORDER BY s.date, s.id`,
  ).all(month) as any[];

  const salesRates = db.prepare(
    `SELECT l.gst_rate, ROUND(SUM(l.taxable), 2) AS taxable, ROUND(SUM(l.cgst), 2) AS cgst, ROUND(SUM(l.sgst), 2) AS sgst, ROUND(SUM(l.igst), 2) AS igst
     FROM sales_invoice_lines l JOIN sales_invoices s ON s.id = l.invoice_id
     WHERE substr(s.date, 1, 7) = ? AND COALESCE(s.gst_bill, 1) = 1 GROUP BY l.gst_rate ORDER BY l.gst_rate`,
  ).all(month);

  const salesHsn = db.prepare(
    `SELECT COALESCE(NULLIF(p.hsn_code, ''), '—') AS hsn, p.name AS product, l.unit, l.gst_rate,
            ROUND(SUM(l.qty), 3) AS qty, ROUND(SUM(l.taxable), 2) AS taxable,
            ROUND(SUM(l.cgst), 2) AS cgst, ROUND(SUM(l.sgst), 2) AS sgst, ROUND(SUM(l.igst), 2) AS igst
     FROM sales_invoice_lines l JOIN sales_invoices s ON s.id = l.invoice_id JOIN products p ON p.id = l.product_id
     WHERE substr(s.date, 1, 7) = ? AND COALESCE(s.gst_bill, 1) = 1 GROUP BY p.id, l.gst_rate ORDER BY hsn, product`,
  ).all(month);

  // ---------- Inward supplies (purchases) ----------
  const purchases = db.prepare(
    `SELECT e.id, e.number, e.invoice_no, e.invoice_date AS date, e.invoice_type, e.reverse_charge, e.taxable_amount, e.cgst, e.sgst, e.igst, e.cess,
            e.invoice_value, e.net_payable, v.name AS party, COALESCE(v.gstin, '') AS gstin, v.state_code
     FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id
     WHERE substr(e.invoice_date, 1, 7) = ? ORDER BY e.invoice_date, e.id`,
  ).all(month) as any[];

  const purchaseRates = db.prepare(
    `SELECT l.gst_rate, ROUND(SUM(l.taxable), 2) AS taxable, ROUND(SUM(l.cgst), 2) AS cgst, ROUND(SUM(l.sgst), 2) AS sgst, ROUND(SUM(l.igst), 2) AS igst
     FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id
     WHERE substr(e.invoice_date, 1, 7) = ? GROUP BY l.gst_rate ORDER BY l.gst_rate`,
  ).all(month);

  // Purchase returns (debit notes) – reduce input credit in the month of the return
  const purchaseReturns = db.prepare(
    `SELECT r.id, r.number, r.date, r.taxable_amount, r.cgst, r.sgst, r.igst, 0 AS cess, r.total AS invoice_value,
            e.number AS entry_number, e.invoice_no, v.name AS party, COALESCE(v.gstin, '') AS gstin
     FROM purchase_returns r JOIN purchase_entries e ON e.id = r.entry_id JOIN vendors v ON v.id = r.vendor_id
     WHERE substr(r.date, 1, 7) = ? ORDER BY r.date, r.id`,
  ).all(month) as any[];

  // Sales returns on GST bills (credit notes) – reduce output tax in the month of the return
  const salesReturns = db.prepare(
    `SELECT r.id, r.number, r.date, r.taxable_amount, r.cgst, r.sgst, r.igst, 0 AS cess, r.total AS invoice_value,
            s.number AS invoice_number, c.name AS party, COALESCE(NULLIF(s.bill_gstin, ''), c.gstin, '') AS gstin
     FROM sales_returns r JOIN sales_invoices s ON s.id = r.invoice_id JOIN customers c ON c.id = r.customer_id
     WHERE substr(r.date, 1, 7) = ? AND r.gst_bill = 1 ORDER BY r.date, r.id`,
  ).all(month) as any[];
  // Bills without GST – not part of GST, shown only as a count
  const nonGst = db.prepare(
    `SELECT COUNT(*) AS count, COALESCE(ROUND(SUM(net_receivable), 2), 0) AS value FROM sales_invoices WHERE substr(date, 1, 7) = ? AND gst_bill = 0`,
  ).get(month) as any;

  // ---------- Totals ----------
  const sum = (rows: any[]) => {
    const t = { count: rows.length, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, invoice_value: 0 };
    for (const x of rows) {
      t.taxable += x.taxable_amount; t.igst += x.igst; t.cgst += x.cgst; t.sgst += x.sgst; t.cess += x.cess || 0; t.invoice_value += x.invoice_value;
    }
    for (const k of ['taxable', 'igst', 'cgst', 'sgst', 'cess', 'invoice_value'] as const) t[k] = round2(t[k]);
    return { ...t, total_tax: round2(t.igst + t.cgst + t.sgst + t.cess) };
  };

  const b2b = sales.filter((s) => s.gstin);
  const b2c = sales.filter((s) => !s.gstin);
  const rcm = purchases.filter((p) => p.reverse_charge);

  const outwardGross = sum(sales);
  const salesRetT = sum(salesReturns);
  // Output tax = sales − credit notes (never below zero per head)
  const outward = {
    ...outwardGross,
    igst: round2(Math.max(0, outwardGross.igst - salesRetT.igst)),
    cgst: round2(Math.max(0, outwardGross.cgst - salesRetT.cgst)),
    sgst: round2(Math.max(0, outwardGross.sgst - salesRetT.sgst)),
    cess: round2(Math.max(0, outwardGross.cess - salesRetT.cess)),
  };
  outward.total_tax = round2(outward.igst + outward.cgst + outward.sgst + outward.cess);
  const inward = sum(purchases);
  const rcmT = sum(rcm);

  const liability: Heads = {
    igst: outward.igst + rcmT.igst,
    cgst: outward.cgst + rcmT.cgst,
    sgst: outward.sgst + rcmT.sgst,
    cess: outward.cess + rcmT.cess,
  };
  // Reverse-charge tax must be paid in cash; it cannot be paid from credit.
  const forwardLiability: Heads = { igst: outward.igst, cgst: outward.cgst, sgst: outward.sgst, cess: outward.cess };
  const retT = sum(purchaseReturns);
  // Input credit = purchases − purchase returns (never below zero per head; any excess is shown as reversal)
  const credit: Heads = {
    igst: Math.max(0, inward.igst - retT.igst),
    cgst: Math.max(0, inward.cgst - retT.cgst),
    sgst: Math.max(0, inward.sgst - retT.sgst),
    cess: Math.max(0, inward.cess - retT.cess),
  };
  // If returns this month are more than this month's purchases, that credit must be paid back (added to tax payable)
  const reversal: Heads = {
    igst: Math.max(0, retT.igst - inward.igst),
    cgst: Math.max(0, retT.cgst - inward.cgst),
    sgst: Math.max(0, retT.sgst - inward.sgst),
    cess: Math.max(0, retT.cess - inward.cess),
  };
  forwardLiability.igst += reversal.igst; forwardLiability.cgst += reversal.cgst; forwardLiability.sgst += reversal.sgst; forwardLiability.cess += reversal.cess;
  liability.igst += reversal.igst; liability.cgst += reversal.cgst; liability.sgst += reversal.sgst; liability.cess += reversal.cess;
  const so = setOff(forwardLiability, credit);
  const cash: Heads = r({
    igst: so.cash.igst + rcmT.igst,
    cgst: so.cash.cgst + rcmT.cgst,
    sgst: so.cash.sgst + rcmT.sgst,
    cess: so.cash.cess + rcmT.cess,
  });
  const cashTotal = round2(cash.igst + cash.cgst + cash.sgst + cash.cess);
  const carryTotal = round2(so.carry_forward.igst + so.carry_forward.cgst + so.carry_forward.sgst + so.carry_forward.cess);

  return {
    month,
    outward: { ...outward, gross: outwardGross, returns: salesRetT, b2b: sum(b2b), b2c: sum(b2c), by_rate: salesRates, by_hsn: salesHsn },
    sales_returns: salesReturns,
    non_gst_sales: nonGst,
    inward: { ...inward, reverse_charge: rcmT, by_rate: purchaseRates, returns: retT },
    purchase_returns: purchaseReturns,
    liability: r(liability),
    credit: r(credit),
    set_off: so.used,
    cash,
    cash_total: cashTotal,
    carry_forward: so.carry_forward,
    carry_forward_total: carryTotal,
    sales: sales.map((s) => ({ ...s, kind: s.gstin ? 'B2B' : 'B2C' })),
    purchases,
  };
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function gstReportCsv(db: Db, month: string): string {
  const g = gstReport(db, month);
  const rows: unknown[][] = [];
  rows.push([`GST report ${month}`]);
  rows.push([]);
  rows.push(['Summary', 'IGST', 'CGST', 'SGST', 'Cess', 'Total']);
  const line = (label: string, h: Heads) => rows.push([label, h.igst, h.cgst, h.sgst, h.cess, round2(h.igst + h.cgst + h.sgst + h.cess)]);
  line('Output GST on sales', g.outward.gross);
  line('Less: sales returns (credit notes)', g.outward.returns);
  line('Output GST (net sales + reverse charge)', g.liability);
  line('Input GST on purchases', g.inward);
  line('Less: purchase returns (debit notes)', g.inward.returns);
  line('Net input GST credit', g.credit);
  line('Tax to pay in cash', g.cash);
  line('Credit carried forward', g.carry_forward);
  rows.push([]);
  rows.push(['Sales invoices']);
  rows.push(['Date', 'Invoice', 'Customer', 'GSTIN', 'Type', 'Taxable', 'IGST', 'CGST', 'SGST', 'Cess', 'Invoice value']);
  for (const s of g.sales) rows.push([s.date, s.number, s.party, s.gstin, s.kind, s.taxable_amount, s.igst, s.cgst, s.sgst, s.cess, s.invoice_value]);
  rows.push([]);
  rows.push(['Sales returns (credit notes)']);
  rows.push(['Date', 'Credit note', 'Against sale', 'Customer', 'GSTIN', 'Taxable', 'IGST', 'CGST', 'SGST', 'Total']);
  for (const r of g.sales_returns) rows.push([r.date, r.number, r.invoice_number, r.party, r.gstin, r.taxable_amount, r.igst, r.cgst, r.sgst, r.invoice_value]);
  rows.push([]);
  rows.push(['Purchase bills']);
  rows.push(['Bill date', 'Entry', 'Bill no', 'Vendor', 'GSTIN', 'Reverse charge', 'Taxable', 'IGST', 'CGST', 'SGST', 'Cess', 'Invoice value']);
  for (const p of g.purchases) rows.push([p.date, p.number, p.invoice_no, p.party, p.gstin, p.reverse_charge ? 'Yes' : 'No', p.taxable_amount, p.igst, p.cgst, p.sgst, p.cess, p.invoice_value]);
  rows.push([]);
  rows.push(['Purchase returns (debit notes)']);
  rows.push(['Date', 'Debit note', 'Against bill', 'Vendor', 'GSTIN', 'Taxable', 'IGST', 'CGST', 'SGST', 'Total']);
  for (const r of g.purchase_returns) rows.push([r.date, r.number, `${r.entry_number} (${r.invoice_no})`, r.party, r.gstin, r.taxable_amount, r.igst, r.cgst, r.sgst, r.invoice_value]);
  rows.push([]);
  rows.push(['HSN summary (sales)']);
  rows.push(['HSN', 'Product', 'Unit', 'GST %', 'Qty', 'Taxable', 'IGST', 'CGST', 'SGST']);
  for (const h of g.outward.by_hsn as any[]) rows.push([h.hsn, h.product, h.unit, h.gst_rate, h.qty, h.taxable, h.igst, h.cgst, h.sgst]);
  return '﻿' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}
