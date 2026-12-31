import type { Db } from './db.js';
import { AppError, round2, todayISO } from './validators.js';
import { currentStock } from './purchaseEntries.js';
import { supplierLedger, supplierSummary } from './purchaseBook.js';
import { customerBalance } from './sales.js';
import { shortestExpiry } from './expiry.js';

/**
 * Reports for every user, chosen from one list: purchase and sales ledgers / registers, credit and debit
 * notes, supplier and customer ledgers, stock, production and GST. Each report is a plain table
 * (columns + rows + totals) so the screen, the Excel download and the print all show the same thing.
 */
export type Kind = 'text' | 'date' | 'money' | 'qty' | 'int' | 'pct';
export type Col = { key: string; label: string; kind?: Kind; total?: boolean; optional?: boolean };
type Party = 'vendor' | 'customer' | 'product';
type Def = {
  id: string; group: string; title: string; help: string;
  dates: boolean; party?: Party; partyRequired?: boolean;
  run: (db: Db, f: { from: string; to: string; party: number | null }) => { columns: Col[]; rows: any[]; summary?: Array<{ label: string; value: number | string; kind?: Kind }> };
};

const MODE: Record<string, string> = { CREDIT: 'Credit', CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', MULTIPLE: 'Multiple', ADJUST: 'Adjusted in account', CHEQUE: 'Cheque' };
const mode = (m?: string | null) => (m ? MODE[m] ?? m.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : '');
const STORE: Record<string, string> = {
  RECEIVING: 'Receiving area', RAW_MATERIAL_STORE: 'Raw material store', SPARE_PARTS_STORE: 'Spare parts store', QUARANTINE: 'Quality check',
  WIP_LINE: 'Production line', FINISHED_GOODS_STORE: 'Finished goods store', DAMAGED_HOLD: 'Damaged items area',
};
const MOVE: Record<string, string> = {
  PURCHASE: 'Purchase', PURCHASE_EDIT: 'Purchase edited', SALE: 'Sale', GRN_RECEIPT: 'Goods received', GRN_ACCEPTED: 'Checked → warehouse', GRN_CHECKED: 'Checked',
  GRN_DAMAGED: 'Damaged on arrival', QC_RELEASE_OUT: 'Quality check release', QC_PASS_SORT: 'Quality check passed', REALLOCATION_OUT: 'Moved out', REALLOCATION_IN: 'Moved in',
  VENDOR_RETURN: 'Returned to vendor', ADMIN_ADD: 'Added (adjustment)', ADMIN_REMOVE: 'Removed (adjustment)', SALES_RETURN: 'Debit note – goods back',
  SALES_RETURN_DAMAGED: 'Debit note – damaged back', PURCHASE_RETURN: 'Credit note – returned to supplier', MFG_CONSUME: 'Used in production',
  MFG_PRODUCE: 'Made in production', MFG_BYPRODUCT: 'Production by-product',
};
const CAT: Record<string, string> = { RAW_MATERIAL: 'Raw material', SPARE_PART: 'Spare part', SEMI_FINISHED: 'Semi-finished', FINISHED_GOOD: 'Finished product' };
const STATUS = (s?: string | null) => (s ? s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : '');
const r3 = (n: number) => Math.round(n * 1000) / 1000;

// shared columns
const C = {
  date: { key: 'date', label: 'Date', kind: 'date' } as Col,
  taxable: { key: 'taxable', label: 'Taxable', kind: 'money', total: true } as Col,
  cgst: { key: 'cgst', label: 'CGST', kind: 'money', total: true } as Col,
  sgst: { key: 'sgst', label: 'SGST', kind: 'money', total: true } as Col,
  igst: { key: 'igst', label: 'IGST', kind: 'money', total: true, optional: true } as Col,
};

const REPORTS: Def[] = [
  // ------------------------------------------------------------------ Purchase
  {
    id: 'purchase_register', group: 'Purchase', title: 'Purchase Ledger (Purchase Register)', dates: true,
    help: 'Every purchase bill with its tax and total.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Bill No.' }, { key: 'invoice_no', label: 'Supplier Bill No.' }, { key: 'party', label: 'Supplier' },
        { key: 'gstin', label: 'GSTIN' }, { key: 'mode', label: 'Payment' }, C.taxable, C.cgst, C.sgst, C.igst,
        { key: 'discount', label: 'Discount', kind: 'money', total: true, optional: true },
        { key: 'freight', label: 'Freight', kind: 'money', total: true, optional: true }, { key: 'round_off', label: 'Round off', kind: 'money', total: true, optional: true },
        { key: 'tcs', label: 'TCS', kind: 'money', total: true, optional: true }, { key: 'total', label: 'Net payable', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT e.date, e.number, e.invoice_no, v.name AS party, COALESCE(v.gstin, '') AS gstin, e.payment_mode, e.taxable_amount AS taxable, e.cgst, e.sgst, e.igst,
                e.discount, e.freight, e.round_off, e.tcs, e.net_payable AS total
         FROM purchase_entries e JOIN vendors v ON v.id = e.vendor_id WHERE e.date BETWEEN ? AND ? ${f.party ? 'AND e.vendor_id = ?' : ''} ORDER BY e.date, e.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, mode: mode(r.payment_mode) })),
    }),
    party: 'vendor',
  },
  {
    id: 'purchase_items', group: 'Purchase', title: 'Purchase – Item-wise', dates: true, party: 'vendor',
    help: 'Every item bought, line by line.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Bill No.' }, { key: 'party', label: 'Supplier' }, { key: 'item', label: 'Item' }, { key: 'batch_no', label: 'Batch', optional: true },
        { key: 'qty', label: 'Qty', kind: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'rate', label: 'Rate', kind: 'money' },
        { key: 'disc_amt', label: 'Discount', kind: 'money', total: true, optional: true }, C.taxable, { key: 'gst_rate', label: 'GST %', kind: 'pct' },
        { key: 'gst', label: 'GST', kind: 'money', total: true }, { key: 'total', label: 'Total', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT e.date, e.number, v.name AS party, l.description AS item, COALESCE(l.batch_no, '') AS batch_no, l.qty, l.unit, l.rate, l.disc_amt, l.taxable, l.gst_rate,
                l.cgst + l.sgst + l.igst AS gst
         FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id JOIN vendors v ON v.id = e.vendor_id
         WHERE e.date BETWEEN ? AND ? ${f.party ? 'AND e.vendor_id = ?' : ''} ORDER BY e.date, e.id, l.line_no`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, gst: round2(r.gst), total: round2(r.taxable + r.gst) })),
    }),
  },
  {
    id: 'credit_notes', group: 'Purchase', title: 'Credit Notes (Purchase Returns)', dates: true, party: 'vendor',
    help: 'Goods returned to suppliers.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Credit Note No.' }, { key: 'against', label: 'Against Bill' }, { key: 'party', label: 'Supplier' }, { key: 'reason', label: 'Reason' },
        C.taxable, C.cgst, C.sgst, C.igst, { key: 'total', label: 'Total', kind: 'money', total: true }],
      rows: db.prepare(
        `SELECT r.date, r.number, COALESCE(e.number, '') AS against, v.name AS party, COALESCE(r.reason, '') AS reason, r.taxable_amount AS taxable, r.cgst, r.sgst, r.igst, r.total
         FROM purchase_returns r JOIN vendors v ON v.id = r.vendor_id LEFT JOIN purchase_entries e ON e.id = r.entry_id
         WHERE r.date BETWEEN ? AND ? ${f.party ? 'AND r.vendor_id = ?' : ''} ORDER BY r.date, r.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[],
    }),
  },
  {
    id: 'supplier_payments', group: 'Purchase', title: 'Supplier Payments', dates: true, party: 'vendor',
    help: 'Money paid to suppliers.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Payment No.' }, { key: 'party', label: 'Supplier' }, { key: 'against', label: 'Against Bill' },
        { key: 'mode', label: 'Mode' }, { key: 'reference', label: 'Reference', optional: true }, { key: 'amount', label: 'Amount', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT p.date, p.number, v.name AS party, COALESCE(e.number, 'On account') AS against, p.mode, COALESCE(p.reference, '') AS reference, p.amount
         FROM supplier_payments p JOIN vendors v ON v.id = p.vendor_id LEFT JOIN purchase_entries e ON e.id = p.entry_id
         WHERE p.date BETWEEN ? AND ? ${f.party ? 'AND p.vendor_id = ?' : ''} ORDER BY p.date, p.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, mode: mode(r.mode) })),
    }),
  },
  {
    id: 'supplier_ledger', group: 'Purchase', title: 'Supplier Ledger (Statement)', dates: true, party: 'vendor', partyRequired: true,
    help: 'One supplier: bills, credit notes and payments with the running balance we owe.',
    run: (db, f) => {
      const l = supplierLedger(db, f.party as number, f.from, f.to);
      return {
        columns: [C.date, { key: 'number', label: 'Voucher No.' }, { key: 'particulars', label: 'Particulars' },
          { key: 'debit', label: 'Debit (paid / returned)', kind: 'money', total: true }, { key: 'credit', label: 'Credit (bills)', kind: 'money', total: true },
          { key: 'balance', label: 'Balance (we owe)', kind: 'money' }],
        rows: l.rows.map((r: any) => ({ date: r.date, number: r.number, particulars: r.particulars, debit: r.debit || null, credit: r.credit || null, balance: r.balance })),
        summary: [{ label: 'Supplier', value: l.vendor.name }, { label: 'Opening balance', value: l.opening, kind: 'money' }, { label: 'Closing balance (we owe)', value: l.closing, kind: 'money' }],
      };
    },
  },
  {
    id: 'supplier_outstanding', group: 'Purchase', title: 'Supplier Outstanding', dates: false,
    help: 'Every supplier: purchases, returns, payments and what we still owe (as of today).',
    run: (db) => ({
      columns: [{ key: 'code', label: 'Code' }, { key: 'party', label: 'Supplier' }, { key: 'gstin', label: 'GSTIN' }, { key: 'purchases', label: 'Purchases', kind: 'money', total: true },
        { key: 'returns', label: 'Credit notes', kind: 'money', total: true }, { key: 'paid', label: 'Paid', kind: 'money', total: true },
        { key: 'balance', label: 'Balance (we owe)', kind: 'money', total: true }, { key: 'open_bills', label: 'Unpaid bills', kind: 'int', total: true }],
      rows: supplierSummary(db).filter((s: any) => s.purchases || s.returns || s.paid).map((s: any) => ({ ...s, party: s.name, gstin: s.gstin ?? '' })),
    }),
  },
  {
    id: 'quotations', group: 'Purchase', title: 'Quotations', dates: true, party: 'vendor',
    help: 'Supplier quotations received.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Quotation No.' }, { key: 'party', label: 'Supplier' }, { key: 'quote_ref', label: 'Supplier Ref.' },
        { key: 'type', label: 'Invoice type' }, { key: 'credit_days', label: 'Credit days', kind: 'int', optional: true }, { key: 'status', label: 'Status' },
        { key: 'total', label: 'Amount', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT q.date, q.number, v.name AS party, q.quote_ref, q.invoice_type, q.credit_days, q.status, q.total_amount AS total
         FROM quotations q JOIN vendors v ON v.id = q.vendor_id WHERE q.date BETWEEN ? AND ? ${f.party ? 'AND q.vendor_id = ?' : ''} ORDER BY q.date, q.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, type: STATUS(r.invoice_type), status: STATUS(r.status) })),
    }),
  },
  {
    id: 'purchase_orders', group: 'Purchase', title: 'Purchase Orders', dates: true, party: 'vendor',
    help: 'Orders placed with suppliers and whether the goods have come.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'PO No.' }, { key: 'party', label: 'Supplier' }, { key: 'quotation', label: 'Quotation' },
        { key: 'expected_date', label: 'Expected', kind: 'date' }, { key: 'status', label: 'Status' }, { key: 'receipt', label: 'Goods' },
        { key: 'total', label: 'Amount', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT po.date, po.number, v.name AS party, COALESCE(q.number, '') AS quotation, po.expected_date, po.status, po.receipt_status, po.total_amount AS total
         FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id LEFT JOIN quotations q ON q.id = po.quotation_id
         WHERE po.date BETWEEN ? AND ? ${f.party ? 'AND po.vendor_id = ?' : ''} ORDER BY po.date, po.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, status: STATUS(r.status), receipt: STATUS(r.receipt_status) })),
    }),
  },
  // ------------------------------------------------------------------ Sales
  {
    id: 'sales_register', group: 'Sales', title: 'Sales Ledger (Sales Register)', dates: true, party: 'customer',
    help: 'Every sales invoice with its tax and total.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Invoice No.' }, { key: 'party', label: 'Customer' }, { key: 'gstin', label: 'GSTIN' }, { key: 'bill', label: 'Bill' },
        { key: 'mode', label: 'Payment' }, C.taxable, C.cgst, C.sgst, C.igst,
        { key: 'discount', label: 'Discount', kind: 'money', total: true, optional: true }, { key: 'freight', label: 'Freight', kind: 'money', total: true, optional: true },
        { key: 'round_off', label: 'Round off', kind: 'money', total: true, optional: true }, { key: 'tcs', label: 'TCS', kind: 'money', total: true, optional: true },
        { key: 'total', label: 'Net receivable', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT s.date, s.number, c.name AS party, COALESCE(NULLIF(s.bill_gstin, ''), c.gstin, '') AS gstin, s.gst_bill, s.payment_mode, s.taxable_amount AS taxable, s.cgst, s.sgst, s.igst,
                s.discount, s.freight, s.round_off, s.tcs, s.net_receivable AS total
         FROM sales_invoices s JOIN customers c ON c.id = s.customer_id WHERE s.date BETWEEN ? AND ? ${f.party ? 'AND s.customer_id = ?' : ''} ORDER BY s.date, s.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, bill: r.gst_bill === 0 ? 'Without GST' : 'GST', mode: mode(r.payment_mode) })),
    }),
  },
  {
    id: 'sales_items', group: 'Sales', title: 'Sales – Item-wise', dates: true, party: 'customer',
    help: 'Every item sold, line by line.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Invoice No.' }, { key: 'party', label: 'Customer' }, { key: 'item', label: 'Item' }, { key: 'batch_no', label: 'Batch', optional: true },
        { key: 'qty', label: 'Qty', kind: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'rate', label: 'Rate', kind: 'money' },
        { key: 'disc_amt', label: 'Discount', kind: 'money', total: true, optional: true }, C.taxable, { key: 'gst_rate', label: 'GST %', kind: 'pct' },
        { key: 'gst', label: 'GST', kind: 'money', total: true }, { key: 'total', label: 'Total', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT s.date, s.number, c.name AS party, l.description AS item, COALESCE(l.batch_no, '') AS batch_no, l.qty, l.unit, l.rate, l.disc_amt, l.taxable, l.gst_rate,
                l.cgst + l.sgst + l.igst AS gst
         FROM sales_invoice_lines l JOIN sales_invoices s ON s.id = l.invoice_id JOIN customers c ON c.id = s.customer_id
         WHERE s.date BETWEEN ? AND ? ${f.party ? 'AND s.customer_id = ?' : ''} ORDER BY s.date, s.id, l.line_no`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, gst: round2(r.gst), total: round2(r.taxable + r.gst) })),
    }),
  },
  {
    id: 'debit_notes', group: 'Sales', title: 'Debit Notes (Sales Returns)', dates: true, party: 'customer',
    help: 'Goods taken back from customers.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Debit Note No.' }, { key: 'against', label: 'Against Invoice' }, { key: 'party', label: 'Customer' }, { key: 'reason', label: 'Reason' },
        { key: 'refund', label: 'Refund' }, C.taxable, C.cgst, C.sgst, C.igst, { key: 'total', label: 'Total', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT r.date, r.number, COALESCE(s.number, '') AS against, c.name AS party, COALESCE(r.reason, '') AS reason, r.refund_mode, r.taxable_amount AS taxable, r.cgst, r.sgst, r.igst, r.total
         FROM sales_returns r JOIN customers c ON c.id = r.customer_id LEFT JOIN sales_invoices s ON s.id = r.invoice_id
         WHERE r.date BETWEEN ? AND ? ${f.party ? 'AND r.customer_id = ?' : ''} ORDER BY r.date, r.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, refund: mode(r.refund_mode) })),
    }),
  },
  {
    id: 'estimates', group: 'Sales', title: 'Sales Estimates', dates: true, party: 'customer',
    help: 'Estimates given to customers and their status.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Estimate No.' }, { key: 'party', label: 'Customer' }, { key: 'valid_until', label: 'Valid until', kind: 'date' },
        { key: 'status', label: 'Status' }, C.taxable, { key: 'gst', label: 'GST', kind: 'money', total: true }, { key: 'total', label: 'Total', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT e.date, e.number, c.name AS party, e.valid_until, e.status, e.taxable_amount AS taxable, e.cgst + e.sgst + e.igst AS gst, e.total
         FROM sales_estimates e JOIN customers c ON c.id = e.customer_id WHERE e.date BETWEEN ? AND ? ${f.party ? 'AND e.customer_id = ?' : ''} ORDER BY e.date, e.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, gst: round2(r.gst), status: STATUS(r.status) })),
    }),
  },
  {
    id: 'customer_ledger', group: 'Sales', title: 'Customer Ledger (Statement)', dates: true, party: 'customer', partyRequired: true,
    help: 'One customer: invoices, money received and debit notes with the running balance they owe.',
    run: (db, f) => {
      const cust = db.prepare(`SELECT id, code, name FROM customers WHERE id = ?`).get(f.party) as any;
      if (!cust) throw new AppError(404, 'NOT_FOUND', 'Customer not found.');
      type R = { date: string; seq: number; id: number; number: string; particulars: string; debit: number; credit: number };
      const all: R[] = [];
      for (const s of db.prepare(`SELECT id, date, number, payment_mode, net_receivable FROM sales_invoices WHERE customer_id = ?`).all(cust.id) as any[]) {
        all.push({ date: s.date, seq: 1, id: s.id, number: s.number, particulars: 'Sales invoice', debit: round2(s.net_receivable), credit: 0 });
        if (s.payment_mode !== 'CREDIT') all.push({ date: s.date, seq: 2, id: s.id, number: s.number, particulars: `Received at sale (${mode(s.payment_mode)})`, debit: 0, credit: round2(s.net_receivable) });
      }
      for (const r of db.prepare(`SELECT r.id, r.date, r.number, r.refund_mode, r.total, s.number AS inv FROM sales_returns r LEFT JOIN sales_invoices s ON s.id = r.invoice_id WHERE r.customer_id = ?`).all(cust.id) as any[]) {
        all.push({ date: r.date, seq: 3, id: r.id, number: r.number, particulars: `Debit note (goods back) against ${r.inv ?? ''}`, debit: 0, credit: round2(r.total) });
        if (r.refund_mode !== 'ADJUST') all.push({ date: r.date, seq: 4, id: r.id, number: r.number, particulars: `Refund paid (${mode(r.refund_mode)})`, debit: round2(r.total), credit: 0 });
      }
      all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq || a.id - b.id));
      let opening = 0; let bal = 0; const rows: any[] = [];
      for (const r of all) {
        if (r.date < f.from) { opening += r.debit - r.credit; continue; }
        if (r.date > f.to) continue;
        if (!rows.length) bal = opening;
        bal += r.debit - r.credit;
        rows.push({ date: r.date, number: r.number, particulars: r.particulars, debit: r.debit || null, credit: r.credit || null, balance: round2(bal) });
      }
      const closing = round2(opening + rows.reduce((s, r) => s + (r.debit ?? 0) - (r.credit ?? 0), 0));
      return {
        columns: [C.date, { key: 'number', label: 'Voucher No.' }, { key: 'particulars', label: 'Particulars' }, { key: 'debit', label: 'Debit (sold / refunded)', kind: 'money', total: true },
          { key: 'credit', label: 'Credit (received / returned)', kind: 'money', total: true }, { key: 'balance', label: 'Balance (they owe)', kind: 'money' }],
        rows,
        summary: [{ label: 'Customer', value: cust.name }, { label: 'Opening balance', value: round2(opening), kind: 'money' }, { label: 'Closing balance (they owe)', value: closing, kind: 'money' }],
      };
    },
  },
  {
    id: 'customer_outstanding', group: 'Sales', title: 'Customer Outstanding', dates: false,
    help: 'Every customer: sales, returns and what they still owe (as of today).',
    run: (db) => ({
      columns: [{ key: 'code', label: 'Code' }, { key: 'party', label: 'Customer' }, { key: 'gstin', label: 'GSTIN' }, { key: 'invoices', label: 'Invoices', kind: 'int', total: true },
        { key: 'sales', label: 'Sales', kind: 'money', total: true }, { key: 'credit_sales', label: 'On credit', kind: 'money', total: true },
        { key: 'returns', label: 'Debit notes', kind: 'money', total: true }, { key: 'balance', label: 'Balance (they owe)', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT c.id, c.code, c.name AS party, COALESCE(c.gstin, '') AS gstin,
                (SELECT COUNT(*) FROM sales_invoices s WHERE s.customer_id = c.id) AS invoices,
                COALESCE((SELECT SUM(net_receivable) FROM sales_invoices s WHERE s.customer_id = c.id), 0) AS sales,
                COALESCE((SELECT SUM(net_receivable) FROM sales_invoices s WHERE s.customer_id = c.id AND s.payment_mode = 'CREDIT'), 0) AS credit_sales,
                COALESCE((SELECT SUM(total) FROM sales_returns r WHERE r.customer_id = c.id), 0) AS returns
         FROM customers c ORDER BY c.name`,
      ).all() as any[]).filter((c) => c.invoices || c.returns).map((c) => ({ ...c, balance: customerBalance(db, c.id) })),
    }),
  },
  // ------------------------------------------------------------------ Stock
  {
    id: 'stock_summary', group: 'Stock', title: 'Stock Summary', dates: false,
    help: 'Stock in hand of every item now, valued at the last purchase rate.',
    run: (db) => ({
      columns: [{ key: 'sku', label: 'Code' }, { key: 'item', label: 'Item' }, { key: 'category', label: 'Category' }, { key: 'qty', label: 'In stock', kind: 'qty' },
        { key: 'unit', label: 'Unit' }, { key: 'rate', label: 'Last rate', kind: 'money' }, { key: 'value', label: 'Value', kind: 'money', total: true },
        { key: 'last_purchase', label: 'Last purchase', kind: 'date' }],
      rows: (currentStock(db) as any[]).map((r) => ({ sku: r.sku, item: r.name, category: CAT[r.category] ?? r.category, qty: r3(r.qty), unit: r.unit, rate: r.last_rate ?? null, value: r.value, last_purchase: r.last_purchase ?? '' })),
    }),
  },
  {
    id: 'stock_ledger', group: 'Stock', title: 'Stock Ledger (Movements)', dates: true, party: 'product',
    help: 'Every stock movement in and out – purchases, sales, production, returns, adjustments.',
    run: (db, f) => ({
      columns: [C.date, { key: 'time', label: 'Time' }, { key: 'item', label: 'Item' }, { key: 'store', label: 'Store' }, { key: 'movement', label: 'Movement' },
        { key: 'ref', label: 'Document' }, { key: 'in_qty', label: 'In', kind: 'qty', total: true }, { key: 'out_qty', label: 'Out', kind: 'qty', total: true }, { key: 'unit', label: 'Unit' }],
      rows: (db.prepare(
        `SELECT date(l.created_at, 'localtime') AS date, strftime('%H:%M', l.created_at, 'localtime') AS time, p.name AS item, p.unit, l.store, l.movement_type, l.ref_number AS ref, l.qty_delta
         FROM stock_ledger l JOIN products p ON p.id = l.product_id
         WHERE date(l.created_at, 'localtime') BETWEEN ? AND ? ${f.party ? 'AND l.product_id = ?' : ''} ORDER BY l.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({
        ...r, store: STORE[r.store] ?? r.store, movement: MOVE[r.movement_type] ?? STATUS(r.movement_type),
        in_qty: r.qty_delta > 0 ? r3(r.qty_delta) : null, out_qty: r.qty_delta < 0 ? r3(-r.qty_delta) : null,
      })),
    }),
  },
  {
    id: 'stock_adjustments', group: 'Stock', title: 'Stock Adjustments', dates: true, party: 'product',
    help: 'Stock added or removed by hand by the Admin / Owner, with the reason.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'No.' }, { key: 'type', label: 'Type' }, { key: 'item', label: 'Item' }, { key: 'store', label: 'Store' },
        { key: 'qty', label: 'Qty', kind: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'value', label: 'Value', kind: 'money', total: true }, { key: 'reason', label: 'Reason' }, { key: 'done_by', label: 'Done by' }],
      rows: (db.prepare(
        `SELECT a.date, a.number, a.type, p.name AS item, p.unit, a.store, a.qty, a.value, COALESCE(a.reason, a.reason_code) AS reason, COALESCE(a.done_by, '') AS done_by
         FROM stock_adjustments a JOIN products p ON p.id = a.product_id WHERE a.date BETWEEN ? AND ? ${f.party ? 'AND a.product_id = ?' : ''} ORDER BY a.date, a.id`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, type: r.type === 'ADD' ? 'Added' : r.type === 'REMOVE' ? 'Removed' : STATUS(r.type), store: STORE[r.store] ?? r.store })),
    }),
  },
  {
    id: 'expiry', group: 'Stock', title: 'Expiry Report', dates: false,
    help: 'Every batch in stock with an expiry, soonest first (as of today).',
    run: (db) => {
      const ex = shortestExpiry(db) as any;
      const rows: any[] = [];
      for (const p of ex.products) for (const b of p.batches) {
        rows.push({ item: p.name, sku: p.sku, batch_no: b.batch_no || '', expiry: b.expiry_date.slice(5, 7) + '/' + b.expiry_date.slice(0, 4), days_left: b.days_left,
          status: b.days_left <= 0 ? 'Expired' : b.days_left <= 30 ? 'Within 30 days' : b.days_left <= 90 ? 'Within 90 days' : 'Safe', qty: r3(b.qty_left), unit: p.unit, party: b.vendor_name, bill: b.entry_number });
      }
      rows.sort((a, b) => a.days_left - b.days_left);
      return {
        columns: [{ key: 'item', label: 'Item' }, { key: 'sku', label: 'Code' }, { key: 'batch_no', label: 'Batch' }, { key: 'expiry', label: 'Expiry' }, { key: 'days_left', label: 'Days left', kind: 'int' },
          { key: 'status', label: 'Status' }, { key: 'qty', label: 'Qty in stock', kind: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'party', label: 'Supplier' }, { key: 'bill', label: 'Bill' }],
        rows,
      };
    },
  },
  // ------------------------------------------------------------------ Production
  {
    id: 'production_register', group: 'Production', title: 'Production Register', dates: true, party: 'product',
    help: 'Every production bill: product made, cost, GST and price quoted.',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Bill No.' }, { key: 'item', label: 'Product made' }, { key: 'qty', label: 'Qty', kind: 'qty' }, { key: 'unit', label: 'Unit' },
        { key: 'cost', label: 'Raw material cost', kind: 'money', total: true }, { key: 'discount', label: 'Discount', kind: 'money', total: true, optional: true },
        C.taxable, C.cgst, C.sgst, { key: 'total', label: 'Total (incl. GST)', kind: 'money', total: true }, { key: 'rate', label: 'Cost / unit', kind: 'money' },
        { key: 'quote', label: 'Price quoted', kind: 'money', total: true }, { key: 'done_by', label: 'By' }],
      rows: (db.prepare(
        `SELECT j.date, j.number, p.name AS item, j.qty, p.unit, j.components_cost AS cost, COALESCE(j.line_discount, 0) + COALESCE(j.discount_amount, 0) AS discount,
                COALESCE(j.taxable_value, j.components_cost) AS taxable, j.cgst, j.sgst, COALESCE(j.total_amount, j.components_cost) AS total, j.rate, j.quote_total AS quote,
                COALESCE(j.created_by, '') AS done_by
         FROM mfg_journals j JOIN products p ON p.id = j.product_id WHERE j.date BETWEEN ? AND ? ${f.party ? 'AND j.product_id = ?' : ''} ORDER BY j.date, j.number`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, discount: round2(r.discount) })),
    }),
  },
  {
    id: 'production_materials', group: 'Production', title: 'Raw Materials Used in Production', dates: true, party: 'product',
    help: 'Every raw material used, by production bill (choose a raw material to see only it).',
    run: (db, f) => ({
      columns: [C.date, { key: 'number', label: 'Bill No.' }, { key: 'made', label: 'Product made' }, { key: 'item', label: 'Raw material' }, { key: 'qty', label: 'Qty', kind: 'qty', total: true },
        { key: 'unit', label: 'Unit' }, { key: 'rate', label: 'Rate', kind: 'money' }, { key: 'amount', label: 'Amount', kind: 'money', total: true },
        { key: 'discount', label: 'Discount', kind: 'money', total: true, optional: true }, C.taxable, { key: 'gst_rate', label: 'GST %', kind: 'pct' },
        { key: 'gst', label: 'GST', kind: 'money', total: true }, { key: 'total', label: 'Total', kind: 'money', total: true }],
      rows: (db.prepare(
        `SELECT j.date, j.number, mp.name AS made, p.name AS item, l.qty, p.unit, l.rate, l.amount, COALESCE(l.line_discount, 0) + COALESCE(l.discount, 0) AS discount,
                COALESCE(l.taxable, l.amount) AS taxable, l.gst_rate, COALESCE(l.gst_amount, 0) AS gst
         FROM mfg_journal_lines l JOIN mfg_journals j ON j.id = l.journal_id JOIN products p ON p.id = l.product_id JOIN products mp ON mp.id = j.product_id
         WHERE l.kind = 'COMPONENT' AND j.date BETWEEN ? AND ? ${f.party ? 'AND l.product_id = ?' : ''} ORDER BY j.date, j.number, l.line_no`,
      ).all(...[f.from, f.to, ...(f.party ? [f.party] : [])]) as any[]).map((r) => ({ ...r, qty: r3(r.qty), discount: round2(r.discount), total: round2(r.taxable + r.gst) })),
    }),
  },
  // ------------------------------------------------------------------ GST
  {
    id: 'gst_summary', group: 'GST', title: 'GST Summary (Output vs Input)', dates: true,
    help: 'Month by month: GST on sales (less debit notes) against GST on purchases (less credit notes) – the net GST to pay.',
    run: (db, f) => {
      const m = new Map<string, any>();
      const add = (month: string, k: string, v: number) => { const x = m.get(month) ?? { month, s_taxable: 0, s_gst: 0, p_taxable: 0, p_gst: 0 }; x[k] = round2(x[k] + v); m.set(month, x); };
      const q = (sql: string) => db.prepare(sql).all(f.from, f.to) as any[];
      for (const r of q(`SELECT substr(date, 1, 7) AS m, SUM(taxable_amount) AS t, SUM(cgst + sgst + igst) AS g FROM sales_invoices WHERE date BETWEEN ? AND ? GROUP BY m`)) { add(r.m, 's_taxable', r.t); add(r.m, 's_gst', r.g); }
      for (const r of q(`SELECT substr(date, 1, 7) AS m, SUM(taxable_amount) AS t, SUM(cgst + sgst + igst) AS g FROM sales_returns WHERE date BETWEEN ? AND ? GROUP BY m`)) { add(r.m, 's_taxable', -r.t); add(r.m, 's_gst', -r.g); }
      for (const r of q(`SELECT substr(date, 1, 7) AS m, SUM(taxable_amount) AS t, SUM(cgst + sgst + igst) AS g FROM purchase_entries WHERE date BETWEEN ? AND ? GROUP BY m`)) { add(r.m, 'p_taxable', r.t); add(r.m, 'p_gst', r.g); }
      for (const r of q(`SELECT substr(date, 1, 7) AS m, SUM(taxable_amount) AS t, SUM(cgst + sgst + igst) AS g FROM purchase_returns WHERE date BETWEEN ? AND ? GROUP BY m`)) { add(r.m, 'p_taxable', -r.t); add(r.m, 'p_gst', -r.g); }
      const rows = [...m.values()].sort((a, b) => a.month.localeCompare(b.month)).map((x) => ({
        ...x, month: `${x.month.slice(5, 7)}/${x.month.slice(0, 4)}`, net: round2(x.s_gst - x.p_gst),
      }));
      return {
        columns: [{ key: 'month', label: 'Month' }, { key: 's_taxable', label: 'Sales taxable', kind: 'money', total: true }, { key: 's_gst', label: 'Output GST', kind: 'money', total: true },
          { key: 'p_taxable', label: 'Purchase taxable', kind: 'money', total: true }, { key: 'p_gst', label: 'Input GST (ITC)', kind: 'money', total: true },
          { key: 'net', label: 'Net GST to pay (− = carry forward)', kind: 'money', total: true }],
        rows,
      };
    },
  },
];

export function reportCatalog() {
  return REPORTS.map(({ id, group, title, help, dates, party, partyRequired }) => ({ id, group, title, help, dates, party: party ?? null, party_required: !!partyRequired }));
}

/** Lists for the "Supplier / Customer / Item" filter */
export function reportParties(db: Db) {
  return {
    vendor: db.prepare(`SELECT id, name, code FROM vendors ORDER BY name`).all(),
    customer: db.prepare(`SELECT id, name, code FROM customers ORDER BY name`).all(),
    product: db.prepare(`SELECT id, name, sku AS code FROM products ORDER BY name`).all(),
  };
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

export function runReport(db: Db, q: { type?: unknown; from?: unknown; to?: unknown; party?: unknown }) {
  const def = REPORTS.find((r) => r.id === String(q.type ?? ''));
  if (!def) throw new AppError(404, 'NO_REPORT', 'Choose a report.');
  const from = String(q.from ?? '') || '2000-01-01';
  const to = String(q.to ?? '') || todayISO();
  if (!isDate(from) || !isDate(to)) throw new AppError(400, 'INVALID_DATE', 'Choose valid dates.');
  if (from > to) throw new AppError(400, 'INVALID_RANGE', '"From" date is after the "To" date.');
  const party = Number(q.party) > 0 ? Number(q.party) : null;
  if (def.partyRequired && !party) throw new AppError(400, 'PARTY_REQUIRED', `Choose the ${def.party === 'vendor' ? 'supplier' : def.party === 'customer' ? 'customer' : 'item'}.`);
  const out = def.run(db, { from, to, party: def.party ? party : null });
  // optional columns are left out when every row is empty / zero
  const columns = out.columns.filter((c) => !c.optional || out.rows.some((r) => r[c.key] != null && r[c.key] !== '' && r[c.key] !== 0));
  const totals: Record<string, number> = {};
  for (const c of columns) if (c.total) totals[c.key] = c.kind === 'qty' ? r3(out.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)) : round2(out.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0));
  return {
    id: def.id, group: def.group, title: def.title, help: def.help,
    from: def.dates ? from : null, to: def.dates ? to : null,
    generated_at: (db.prepare(`SELECT datetime('now', 'localtime') AS t`).get() as any).t,
    columns, rows: out.rows, totals, summary: out.summary ?? [], count: out.rows.length,
  };
}

/** Same report as a CSV file that opens in Excel */
export function reportCsv(db: Db, q: { type?: unknown; from?: unknown; to?: unknown; party?: unknown }): { name: string; csv: string } {
  const r = runReport(db, q);
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const dmy = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : d);
  const cell = (c: Col, v: any) => (v == null ? '' : c.kind === 'date' ? dmy(String(v)) : v);
  const lines = [
    esc(r.title),
    r.from ? esc(`From ${dmy(r.from)} to ${dmy(r.to as string)}`) : esc(`As of ${dmy(todayISO())}`),
    ...r.summary.map((s) => [s.label, s.value].map(esc).join(',')),
    '',
    ['S.No.', ...r.columns.map((c) => c.label)].map(esc).join(','),
    ...r.rows.map((row, i) => [i + 1, ...r.columns.map((c) => cell(c, row[c.key]))].map(esc).join(',')),
  ];
  if (Object.keys(r.totals).length) lines.push(['Total', ...r.columns.map((c) => (c.key in r.totals ? r.totals[c.key] : ''))].map(esc).join(','));
  return { name: `${r.id}_${r.from ?? todayISO()}_${r.to ?? ''}`.replace(/_$/, '') + '.csv', csv: '﻿' + lines.join('\r\n') };
}
