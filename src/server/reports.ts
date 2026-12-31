import type { Db } from './db.js';
import { AppError } from './validators.js';

/**
 * Daily work report – every action recorded in the activity log (audit_logs) for one day,
 * grouped by ERP section, with the document number, amount and who did it.
 */

export function migrateReports(db: Db): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(audit_logs)`).all() as Array<{ name: string }>).map((c) => c.name));
  if (!cols.has('done_by')) db.exec(`ALTER TABLE audit_logs ADD COLUMN done_by TEXT`);
  // role of the person (for the Owner / Admin notifications of employee actions)
  if (!cols.has('done_role')) db.exec(`ALTER TABLE audit_logs ADD COLUMN done_role TEXT`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at)`);
}

/** Section of the ERP each action belongs to, in screen order. */
export const SECTIONS = [
  'Masters',
  'Staff logins',
  'Vendors',
  'Quotations',
  'Purchase entry',
  'Purchase orders',
  'Credit notes',
  'Supplier payments',
  'Supplier invoices',
  'Receive goods',
  'Production (manufacturing journal)',
  'Production orders',
  'Quality checks',
  'Finish production',
  'Move stock',
  'Vendor returns',
  'Stock adjustment (Admin)',
  'Customers',
  'Sales',
  'Estimates',
  'Debit notes',
  'Other',
] as const;

export function sectionOf(action: string, entityType: string): string {
  if (entityType === 'product') return 'Masters';
  if (entityType === 'app_user') return 'Staff logins';
  if (entityType === 'vendor') return 'Vendors';
  if (entityType === 'quotation') return 'Quotations';
  if (entityType === 'purchase_entry') return 'Purchase entry';
  if (entityType === 'purchase_order') return 'Purchase orders';
  if (entityType === 'purchase_return') return 'Credit notes';
  if (entityType === 'supplier_payment') return 'Supplier payments';
  if (entityType === 'supplier_invoice') return 'Supplier invoices';
  if (entityType === 'grn' || entityType === 'grn_line') return 'Receive goods';
  if (entityType === 'mfg_journal' || entityType === 'mfg_bom') return 'Production (manufacturing journal)';
  if (action.startsWith('SFG_QC')) return 'Quality checks';
  if (action === 'COMPLETE_MO') return 'Finish production';
  if (entityType === 'production_order') return 'Production orders';
  if (entityType === 'stock_reallocation') return 'Move stock';
  if (entityType === 'vendor_return') return 'Vendor returns';
  if (entityType === 'stock_adjustment') return 'Stock adjustment (Admin)';
  if (entityType === 'customer') return 'Customers';
  if (entityType === 'sales_invoice') return 'Sales';
  if (entityType === 'sales_estimate') return 'Estimates';
  if (entityType === 'sales_return') return 'Debit notes';
  return 'Other';
}

const ACTION_LABEL: Record<string, string> = {
  CREATE_USER: 'Staff login created',
  UPDATE_USER: 'Staff login changed',
  DELETE_USER: 'Staff login deleted',
  CREATE_PRODUCT: 'Product added',
  RECODE_PRODUCT: 'Item code changed',
  VERIFY_VENDOR: 'Vendor verified',
  SUBMIT_VENDOR: 'Vendor submitted for approval',
  RESUBMIT_VENDOR: 'Vendor corrected & resubmitted',
  APPROVE_VENDOR: 'Vendor approved (active)',
  ACTIVATE_VENDOR: 'Vendor made active',
  REJECT_VENDOR: 'Vendor rejected',
  SEND_TO_VENDOR: 'Acceptance sent to vendor',
  CREATE_QUOTATION: 'Quotation created',
  APPROVE_QUOTATION: 'Quotation approved',
  CREATE_PURCHASE_ENTRY: 'Purchase bill entered',
  RECEIVE_PURCHASE_ENTRY: 'Goods checked & sent to warehouse',
  UPDATE_PURCHASE_ENTRY: 'Purchase bill edited',
  CREATE_PURCHASE_RETURN: 'Credit note (goods returned)',
  SUPPLIER_PAYMENT: 'Payment made to supplier',
  ISSUE_PO: 'Purchase order issued',
  VERIFY_INVOICE: 'Supplier invoice verified',
  POST_GRN: 'Goods received',
  GRN_QC_PASSED: 'Incoming quality check passed',
  GRN_QC_FAILED: 'Incoming quality check failed',
  CREATE_MO: 'Production order created',
  ISSUE_TO_LINE: 'Material sent to line',
  SFG_QC_PASS: 'Quality check passed',
  SFG_QC_FAIL: 'Quality check failed',
  SFG_QC_PASSED: 'Quality check passed',
  SFG_QC_FAILED: 'Quality check failed',
  COMPLETE_MO: 'Production finished',
  SURPLUS_REALLOCATION: 'Stock moved to spare store',
  VENDOR_RETURN: 'Returned to vendor (debit note)',
  CREATE_CUSTOMER: 'Customer added',
  UPDATE_CUSTOMER_GSTIN: 'Customer GSTIN added',
  CREATE_SALES_INVOICE: 'Sales invoice made',
  CREATE_ESTIMATE: 'Estimate made',
  CONVERT_ESTIMATE: 'Estimate converted to sale',
  CANCEL_ESTIMATE: 'Estimate cancelled',
  CREATE_SALES_RETURN: 'Debit note (goods back from customer)',
  CREATE_MFG_JOURNAL: 'Manufacturing journal – product made',
  UPDATE_MFG_JOURNAL: 'Production bill edited',
  DELETE_MFG_JOURNAL: 'Production bill deleted',
  CREATE_BOM: 'BOM saved',
  ADMIN_STOCK_ADD: 'Stock added by Admin',
  ADMIN_STOCK_REMOVE: 'Stock removed by Admin',
};
export const actionLabel = (a: string) => ACTION_LABEL[a] ?? a.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());

/** Document number and amount for the record an activity refers to. */
export function lookup(db: Db, entityType: string, id: number): { reference: string; amount: number | null } {
  const q = (sql: string) => {
    try { return db.prepare(sql).get(id) as any; } catch { return undefined; }
  };
  let r: any;
  switch (entityType) {
    case 'product': r = q(`SELECT sku || ' – ' || name AS reference, NULL AS amount FROM products WHERE id = ?`); break;
    case 'vendor': r = q(`SELECT code || ' – ' || name AS reference, NULL AS amount FROM vendors WHERE id = ?`); break;
    case 'quotation': r = q(`SELECT number AS reference, total_amount AS amount FROM quotations WHERE id = ?`); break;
    case 'purchase_order': r = q(`SELECT number AS reference, total_amount AS amount FROM purchase_orders WHERE id = ?`); break;
    case 'purchase_return': r = q(`SELECT r.number || ' – ' || v.name AS reference, r.total AS amount FROM purchase_returns r JOIN vendors v ON v.id = r.vendor_id WHERE r.id = ?`); break;
    case 'supplier_payment': r = q(`SELECT p.number || ' – ' || v.name AS reference, p.amount AS amount FROM supplier_payments p JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ?`); break;
    case 'purchase_entry': r = q(`SELECT number || ' (bill ' || invoice_no || ')' AS reference, net_payable AS amount FROM purchase_entries WHERE id = ?`); break;
    case 'supplier_invoice': r = q(`SELECT number AS reference, total_amount AS amount FROM supplier_invoices WHERE id = ?`); break;
    case 'grn': r = q(`SELECT number AS reference, NULL AS amount FROM grns WHERE id = ?`); break;
    case 'grn_line': r = q(`SELECT g.number AS reference, NULL AS amount FROM grn_lines l JOIN grns g ON g.id = l.grn_id WHERE l.id = ?`); break;
    case 'production_order': r = q(`SELECT number AS reference, NULL AS amount FROM production_orders WHERE id = ?`); break;
    case 'stock_reallocation': r = q(`SELECT number AS reference, NULL AS amount FROM stock_reallocations WHERE id = ?`); break;
    case 'customer': r = q(`SELECT code || ' – ' || name AS reference, NULL AS amount FROM customers WHERE id = ?`); break;
    case 'sales_invoice': r = q(`SELECT s.number || ' – ' || c.name AS reference, s.net_receivable AS amount FROM sales_invoices s JOIN customers c ON c.id = s.customer_id WHERE s.id = ?`); break;
    case 'sales_estimate': r = q(`SELECT e.number || ' – ' || c.name AS reference, e.total AS amount FROM sales_estimates e JOIN customers c ON c.id = e.customer_id WHERE e.id = ?`); break;
    case 'sales_return': r = q(`SELECT r.number || ' – ' || c.name AS reference, r.total AS amount FROM sales_returns r JOIN customers c ON c.id = r.customer_id WHERE r.id = ?`); break;
    case 'mfg_journal': r = q(`SELECT j.number || ' – ' || j.qty || ' ' || p.unit || ' ' || p.name AS reference, j.effective_cost AS amount FROM mfg_journals j JOIN products p ON p.id = j.product_id WHERE j.id = ?`); break;
    case 'mfg_bom': r = q(`SELECT 'BOM ' || name AS reference, NULL AS amount FROM mfg_boms WHERE id = ?`); break;
    case 'stock_adjustment': r = q(`SELECT a.number || ' – ' || p.name AS reference, a.value AS amount FROM stock_adjustments a JOIN products p ON p.id = a.product_id WHERE a.id = ?`); break;
    case 'vendor_return': r = q(`SELECT number || ' / ' || debit_note_no AS reference, total_amount AS amount FROM vendor_returns WHERE id = ?`); break;
  }
  return { reference: r?.reference ?? `#${id}`, amount: r?.amount ?? null };
}

const MONEY_ACTIONS = new Set(['CREATE_QUOTATION', 'ISSUE_PO', 'CREATE_PURCHASE_ENTRY', 'VERIFY_INVOICE', 'VENDOR_RETURN', 'CREATE_SALES_INVOICE', 'ADMIN_STOCK_ADD', 'ADMIN_STOCK_REMOVE', 'CREATE_ESTIMATE', 'CREATE_SALES_RETURN', 'CREATE_MFG_JOURNAL']);

export function dailyReport(db: Db, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError(400, 'INVALID_DATE', 'Choose a valid date.');
  // created_at is stored in UTC; the report uses this computer's local day
  const logs = db.prepare(
    `SELECT id, stage, action, entity_type, entity_id, summary, done_by, created_at,
            time(created_at, 'localtime') AS time
     FROM audit_logs WHERE date(created_at, 'localtime') = ? ORDER BY id`,
  ).all(date) as any[];

  const rows = logs.map((l, i) => {
    const { reference, amount } = lookup(db, l.entity_type, l.entity_id);
    return {
      sno: i + 1,
      id: l.id,
      time: l.time,
      section: sectionOf(l.action, l.entity_type),
      action: actionLabel(l.action),
      reference,
      details: l.summary,
      // only count money once – when the document is created / issued
      amount: MONEY_ACTIONS.has(l.action) ? amount : null,
      done_by: l.done_by ?? '',
    };
  });

  const order = (s: string) => { const i = (SECTIONS as readonly string[]).indexOf(s); return i < 0 ? 999 : i; };
  const bySection = new Map<string, { section: string; count: number; amount: number }>();
  for (const r of rows) {
    const s = bySection.get(r.section) ?? { section: r.section, count: 0, amount: 0 };
    s.count += 1;
    s.amount = Math.round((s.amount + (r.amount ?? 0)) * 100) / 100;
    bySection.set(r.section, s);
  }
  const sections = [...bySection.values()].sort((a, b) => order(a.section) - order(b.section));
  return {
    date,
    generated_at: (db.prepare(`SELECT datetime('now', 'localtime') AS t`).get() as any).t,
    total: rows.length,
    last_id: logs.length ? logs[logs.length - 1].id : 0,
    people: [...new Set(rows.map((r) => r.done_by).filter(Boolean))],
    sections,
    rows,
  };
}

/** Days that have any activity (newest first) – for the date list. */
export function reportDays(db: Db, limit = 60) {
  return db.prepare(
    `SELECT date(created_at, 'localtime') AS date, COUNT(*) AS count FROM audit_logs GROUP BY 1 ORDER BY 1 DESC LIMIT ?`,
  ).all(limit);
}

/** Excel-ready CSV (UTF-8 with BOM so ₹ and names show correctly in Excel). */
export function dailyReportCsv(db: Db, date: string): string {
  const rep = dailyReport(db, date);
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    // also stop spreadsheet formula injection from typed-in text
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines: string[] = [];
  lines.push(esc(`ERP Suite – Daily Work Report – ${date}`));
  lines.push(esc(`Generated ${rep.generated_at} · ${rep.total} activities`));
  lines.push('');
  lines.push(['S.No', 'Time', 'Section', 'Action', 'Reference', 'Details', 'Amount (₹)', 'Done by'].map(esc).join(','));
  for (const r of rep.rows) {
    lines.push([r.sno, r.time, r.section, r.action, r.reference, r.details, r.amount ?? '', r.done_by].map(esc).join(','));
  }
  lines.push('');
  lines.push(['Section', 'Activities', 'Amount (₹)'].map(esc).join(','));
  for (const s of rep.sections) lines.push([s.section, s.count, s.amount || ''].map(esc).join(','));
  lines.push(['Total', rep.total, rep.sections.reduce((a, s) => a + s.amount, 0) || ''].map(esc).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}
