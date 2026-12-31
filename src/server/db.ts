import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { activateApprovedVendors, migrateVendorOnboarding } from './vendors.js';
import { addMissingPurchaseStock, migratePurchaseEntries, recodeProductsOnce } from './purchaseEntries.js';
import { migrateSales } from './sales.js';
import { migrateSalesBook } from './salesBook.js';
import { migratePurchaseBook } from './purchaseBook.js';
import { migrateGoodsReceipts } from './goodsReceipt.js';
import { migrateReports } from './reports.js';
import { migrateStockAdjust } from './stockAdjust.js';
import { migrateManufacturing } from './manufacturing.js';
import { migrateMaterialGroups } from './rawMaterialList.js';
import { migrateNotifications } from './notifications.js';
import { migrateUsers } from './users.js';

export type Db = DatabaseSync;

export const PRODUCT_CATEGORIES = ['RAW_MATERIAL', 'SPARE_PART', 'SEMI_FINISHED', 'FINISHED_GOOD'] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export const STORE_LOCATIONS = [
  'RECEIVING',
  'RAW_MATERIAL_STORE',
  'SPARE_PARTS_STORE',
  'QUARANTINE',
  'WIP_LINE',
  'FINISHED_GOODS_STORE',
  'DAMAGED_HOLD',
] as const;
export type StoreLocation = (typeof STORE_LOCATIONS)[number];

export function createDatabase(dbPath?: string): Db {
  const target = dbPath ?? path.join(process.cwd(), 'data', 'erp.db');
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  const db = new DatabaseSync(target);
  db.exec('PRAGMA foreign_keys = ON;');
  if (target !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      gstin TEXT,
      state_code TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      address TEXT,
      payment_terms TEXT DEFAULT 'Net 30',
      verified INTEGER NOT NULL DEFAULT 0,
      verified_by TEXT,
      verified_at TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('RAW_MATERIAL','SPARE_PART','SEMI_FINISHED','FINISHED_GOOD')),
      unit TEXT NOT NULL DEFAULT 'PCS',
      hsn_code TEXT NOT NULL,
      gst_rate REAL NOT NULL DEFAULT 18,
      standard_cost REAL NOT NULL DEFAULT 0,
      reorder_level REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS quotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      quote_ref TEXT NOT NULL,
      date TEXT NOT NULL,
      valid_until TEXT,
      delivery_days INTEGER DEFAULT 7,
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','REJECTED','CONVERTED')),
      approved_by TEXT,
      approved_at TEXT,
      notes TEXT,
      total_amount REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS quotation_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty REAL NOT NULL CHECK (qty > 0),
      unit_rate REAL NOT NULL CHECK (unit_rate >= 0),
      gst_rate REAL NOT NULL DEFAULT 18,
      line_total REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      quotation_id INTEGER NOT NULL REFERENCES quotations(id),
      date TEXT NOT NULL,
      expected_date TEXT,
      status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')),
      receipt_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (receipt_status IN ('PENDING','PARTIAL','RECEIVED')),
      total_amount REAL NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS purchase_order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      quotation_line_id INTEGER NOT NULL REFERENCES quotation_lines(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty REAL NOT NULL CHECK (qty > 0),
      received_qty REAL NOT NULL DEFAULT 0,
      unit_rate REAL NOT NULL,
      gst_rate REAL NOT NULL,
      line_total REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS grns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      po_id INTEGER NOT NULL REFERENCES purchase_orders(id),
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      date TEXT NOT NULL,
      vehicle_no TEXT,
      qc_required INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'POSTED',
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS grn_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grn_id INTEGER NOT NULL REFERENCES grns(id) ON DELETE CASCADE,
      po_line_id INTEGER NOT NULL REFERENCES purchase_order_lines(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      category TEXT NOT NULL,
      received_qty REAL NOT NULL CHECK (received_qty >= 0),
      accepted_qty REAL NOT NULL CHECK (accepted_qty >= 0),
      damaged_qty REAL NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
      rejected_qty REAL NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
      assigned_store TEXT NOT NULL,
      qc_status TEXT NOT NULL DEFAULT 'NA' CHECK (qc_status IN ('NA','PENDING','PASSED','FAILED')),
      billed_qty REAL NOT NULL DEFAULT 0,
      unit_rate REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS supplier_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      po_id INTEGER NOT NULL REFERENCES purchase_orders(id),
      grn_id INTEGER REFERENCES grns(id),
      vendor_invoice_no TEXT NOT NULL,
      fiscal_year TEXT NOT NULL,
      invoice_date TEXT NOT NULL,
      taxable_total REAL NOT NULL,
      cgst_total REAL NOT NULL DEFAULT 0,
      sgst_total REAL NOT NULL DEFAULT 0,
      igst_total REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL,
      outstanding_amount REAL NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'VERIFIED',
      status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','CANCELLED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (vendor_id, vendor_invoice_no, fiscal_year)
    );

    CREATE TABLE IF NOT EXISTS supplier_invoice_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES supplier_invoices(id) ON DELETE CASCADE,
      grn_line_id INTEGER NOT NULL REFERENCES grn_lines(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty REAL NOT NULL CHECK (qty > 0),
      returned_qty REAL NOT NULL DEFAULT 0,
      unit_rate REAL NOT NULL,
      gst_rate REAL NOT NULL,
      taxable_value REAL NOT NULL,
      cgst REAL NOT NULL DEFAULT 0,
      sgst REAL NOT NULL DEFAULT 0,
      igst REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_balances (
      product_id INTEGER NOT NULL REFERENCES products(id),
      store TEXT NOT NULL CHECK (store IN ('RECEIVING','RAW_MATERIAL_STORE','SPARE_PARTS_STORE','QUARANTINE','WIP_LINE','FINISHED_GOODS_STORE','DAMAGED_HOLD')),
      qty REAL NOT NULL DEFAULT 0 CHECK (qty >= 0),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (product_id, store)
    );

    CREATE TABLE IF NOT EXISTS stock_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      store TEXT NOT NULL,
      movement_type TEXT NOT NULL,
      qty_delta REAL NOT NULL,
      ref_type TEXT NOT NULL,
      ref_id INTEGER NOT NULL,
      ref_number TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS production_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      supervisor TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS production_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      line_id INTEGER NOT NULL REFERENCES production_lines(id),
      fg_product_id INTEGER NOT NULL REFERENCES products(id),
      planned_qty REAL NOT NULL CHECK (planned_qty > 0),
      produced_qty REAL NOT NULL DEFAULT 0,
      rejected_qty REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','MATERIALS_ISSUED','IN_PROGRESS','QC_HOLD','COMPLETED','CLOSED')),
      fg_compliance_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (fg_compliance_status IN ('PENDING','COMPLIANT','NON_COMPLIANT')),
      started_at TEXT,
      completed_at TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS production_order_materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      required_qty REAL NOT NULL CHECK (required_qty > 0),
      issued_qty REAL NOT NULL DEFAULT 0,
      consumed_qty REAL NOT NULL DEFAULT 0,
      reallocated_qty REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sfg_qc_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
      stage_name TEXT NOT NULL,
      parameter_name TEXT NOT NULL,
      min_spec REAL,
      max_spec REAL,
      measured_value REAL NOT NULL,
      result TEXT NOT NULL CHECK (result IN ('PASS','FAIL')),
      inspector TEXT NOT NULL,
      notes TEXT,
      checked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS fg_compliance_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
      standard_code TEXT NOT NULL,
      inspector TEXT NOT NULL,
      passed_qty REAL NOT NULL,
      rejected_qty REAL NOT NULL DEFAULT 0,
      result TEXT NOT NULL CHECK (result IN ('COMPLIANT','NON_COMPLIANT')),
      notes TEXT,
      checked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stock_reallocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      from_store TEXT NOT NULL,
      to_store TEXT NOT NULL,
      qty REAL NOT NULL CHECK (qty > 0),
      production_order_id INTEGER REFERENCES production_orders(id),
      reason TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendor_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      debit_note_no TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      invoice_id INTEGER REFERENCES supplier_invoices(id),
      grn_id INTEGER REFERENCES grns(id),
      date TEXT NOT NULL,
      reason TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendor_return_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_id INTEGER NOT NULL REFERENCES vendor_returns(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      from_store TEXT NOT NULL,
      qty REAL NOT NULL CHECK (qty > 0),
      unit_rate REAL NOT NULL,
      gst_rate REAL NOT NULL DEFAULT 18,
      line_total REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stage TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  migrateReports(db);
  migrateVendorOnboarding(db);
  migratePurchaseEntries(db);
  migrateGoodsReceipts(db);
  migrateSales(db);
  migrateSalesBook(db);
  migratePurchaseBook(db);
  migrateStockAdjust(db);
  migrateManufacturing(db);
  migrateMaterialGroups(db);
  migrateNotifications(db);
  migrateUsers(db);
  recodeProductsOnce(db);
  activateApprovedVendors(db);
  addMissingPurchaseStock(db);
}

const ALL_CHECKED = JSON.stringify({ gstin_checked: true, pan_checked: true, bank_checked: true, address_checked: true, terms_agreed: true });

export function seedDemoData(db: Db): void {
  const count = (db.prepare('SELECT COUNT(*) AS n FROM vendors').get() as { n: number }).n;
  if (count > 0) return;

  db.prepare(`
    INSERT INTO vendors (code, name, gstin, state_code, pan, email, phone, address, payment_terms, verified, verified_by, verified_at, status)
    VALUES
      ('VEND-001', 'Bharat Steel & Alloys Pvt Ltd', '27AABCU9603R1ZM', '27', 'AABCU9603R', 'sales@bharatsteel.in', '+91-9820011122', 'MIDC Pune, MH', 'Net 30', 1, 'Manager', datetime('now'), 'ACTIVE'),
      ('VEND-002', 'Precision Spares & Bearings Co', '29AABCU9603R1ZI', '29', 'AABCU9603R', 'orders@precisionspares.in', '+91-9845022233', 'Peenya, Bengaluru, KA', 'Net 15', 1, 'Manager', datetime('now'), 'ACTIVE'),
      ('VEND-003', 'Unverified New Traders', NULL, '27', NULL, 'info@newtraders.in', '+91-9811133344', 'Thane, MH', 'Advance', 0, NULL, NULL, 'PENDING_APPROVAL')
  `).run();
  db.exec(`UPDATE vendors SET registration_type = 'MANUAL' WHERE gstin IS NULL`);
  // Approval history for the demo vendors: two already approved and sent, one waiting for the manager
  const snap = (id: number) => JSON.stringify(db.prepare('SELECT id, code, name, gstin, state_code, pan, email, phone, address, payment_terms FROM vendors WHERE id = ?').get(id));
  db.prepare(`
    INSERT INTO vendor_approvals (number, vendor_id, status, details_json, justification, requested_by, requested_role, decided_by, decided_role, decided_at, remarks, checklist_json, sent_by, sent_at, sent_channel, sent_to)
    VALUES
      ('VAR/DEMO/0001', 1, 'APPROVED', ?, 'Annual rate contract for CR sheet', 'Purchase Manager', 'PURCHASE_MANAGER', 'Manager', 'MANAGER', datetime('now'), 'Documents verified', ?, 'Purchase Manager', datetime('now'), 'EMAIL', 'sales@bharatsteel.in'),
      ('VAR/DEMO/0002', 2, 'APPROVED', ?, 'Bearings & seals for maintenance', 'Purchase Manager', 'PURCHASE_MANAGER', 'Manager', 'MANAGER', datetime('now'), 'Documents verified', ?, 'Purchase Manager', datetime('now'), 'EMAIL', 'orders@precisionspares.in')
  `).run(snap(1), ALL_CHECKED, snap(2), ALL_CHECKED);
  db.prepare(`
    INSERT INTO vendor_approvals (number, vendor_id, status, details_json, justification, requested_by, requested_role)
    VALUES ('VAR/DEMO/0003', 3, 'PENDING', ?, 'Local backup supplier for urgent consumables', 'Purchase Manager', 'PURCHASE_MANAGER')
  `).run(snap(3));

  db.prepare(`
    INSERT INTO products (sku, name, category, unit, hsn_code, gst_rate, standard_cost, reorder_level)
    VALUES
      ('CR01', 'Cold Rolled Steel Sheet (2mm)', 'RAW_MATERIAL', 'KG', '7209', 18, 85, 200),
      ('IC01', 'Industrial Copper Wire Coil', 'RAW_MATERIAL', 'KG', '7408', 18, 620, 50),
      ('SB01', 'SKF 6205 Ball Bearing', 'SPARE_PART', 'PCS', '8482', 18, 240, 20),
      ('HS01', 'Hydraulic Seal Kit M16', 'SPARE_PART', 'SET', '4016', 18, 450, 10),
      ('HD01', 'Heavy Duty Stator Housing', 'FINISHED_GOOD', 'PCS', '8503', 18, 1450, 15)
  `).run();

  db.prepare(`
    INSERT INTO production_lines (code, name, supervisor)
    VALUES
      ('LINE-A', 'Line A - Stamping & Assembly', 'Rajesh Kumar'),
      ('LINE-B', 'Line B - CNC Machining & Finishing', 'Anita Sharma')
  `).run();

  // Seed initial approved quotation from Bharat Steel so user can test PO matching immediately
  const q = db.prepare(`
    INSERT INTO quotations (number, vendor_id, quote_ref, date, valid_until, delivery_days, status, approved_by, approved_at, notes, total_amount)
    VALUES ('QT/26-27/0001', 1, 'BS-Q-8841', date('now'), date('now', '+30 day'), 5, 'APPROVED', 'Purchase Head', datetime('now'), 'Annual rate contract batch', 59000)
  `).run();
  const qId = Number(q.lastInsertRowid);
  db.prepare(`
    INSERT INTO quotation_lines (quotation_id, product_id, qty, unit_rate, gst_rate, line_total)
    VALUES (?, 1, 500, 85, 18, 50150), (?, 3, 25, 240, 18, 7080)
  `).run(qId, qId);
  db.prepare(`UPDATE quotations SET total_amount = 57230 WHERE id = ?`).run(qId);
}
