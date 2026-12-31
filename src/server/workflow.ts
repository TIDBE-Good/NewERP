import type { Db, ProductCategory, StoreLocation } from './db.js';
import { currentActor, currentRole } from './context.js';
import { AppError, calcLineTotals, fyLabel, round2, todayISO, validateGstin } from './validators.js';

export const COMPANY_STATE_CODE = '27'; // Maharashtra default plant state

export function withTx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = fn();
    db.exec('COMMIT');
    return res;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

export function nextSeq(db: Db, table: string, prefix: string): string {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  const fy = fyLabel(todayISO());
  return `${prefix}/${fy}/${String(row.n + 1).padStart(4, '0')}`;
}

/** Next number in its own series (PREFIX/FY/0001), counting only documents of that prefix and year – keeps each series gap-free. */
export function nextSeqFor(db: Db, table: string, prefix: string, date = todayISO()): string {
  const fy = fyLabel(date);
  const like = `${prefix}/${fy}/%`;
  const rows = db.prepare(`SELECT number FROM ${table} WHERE number LIKE ?`).all(like) as Array<{ number: string }>;
  const max = rows.reduce((m, r) => Math.max(m, Number(r.number.split('/').pop()) || 0), 0);
  return `${prefix}/${fy}/${String(max + 1).padStart(4, '0')}`;
}

export function logAudit(db: Db, stage: string, action: string, entityType: string, entityId: number, summary: string) {
  db.prepare(`INSERT INTO audit_logs (stage, action, entity_type, entity_id, summary, done_by, done_role) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    stage, action, entityType, entityId, summary, currentActor(), currentRole(),
  );
}

export function adjustStock(
  db: Db,
  p: {
    productId: number;
    store: StoreLocation;
    delta: number;
    movementType: string;
    refType: string;
    refId: number;
    refNumber: string;
    notes?: string;
  },
) {
  const existing = db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(p.productId, p.store) as
    | { qty: number }
    | undefined;
  const current = existing?.qty ?? 0;
  const next = round2(current + p.delta);
  if (next < 0) {
    const prod = db.prepare(`SELECT name FROM products WHERE id = ?`).get(p.productId) as { name: string } | undefined;
    throw new AppError(
      422,
      'INSUFFICIENT_STOCK',
      `Insufficient stock for ${prod?.name ?? `Product #${p.productId}`} in ${p.store}: available ${current}, requested ${Math.abs(p.delta)}.`,
    );
  }
  if (existing) {
    db.prepare(`UPDATE stock_balances SET qty = ?, updated_at = datetime('now') WHERE product_id = ? AND store = ?`).run(
      next, p.productId, p.store,
    );
  } else {
    db.prepare(`INSERT INTO stock_balances (product_id, store, qty) VALUES (?, ?, ?)`).run(p.productId, p.store, next);
  }
  db.prepare(
    `INSERT INTO stock_ledger (product_id, store, movement_type, qty_delta, ref_type, ref_id, ref_number, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(p.productId, p.store, p.movementType, p.delta, p.refType, p.refId, p.refNumber, p.notes ?? null);
}

export function targetStoreForCategory(category: ProductCategory): StoreLocation {
  if (category === 'RAW_MATERIAL') return 'RAW_MATERIAL_STORE';
  if (category === 'SPARE_PART') return 'SPARE_PARTS_STORE';
  if (category === 'FINISHED_GOOD') return 'FINISHED_GOODS_STORE';
  return 'WIP_LINE';
}

// ============================================================================
// STAGE 1: SUPPLIER VERIFICATION
// ============================================================================

// Vendor registration, manager approval and sending acceptance to the vendor live in vendors.ts

export function createQuotation(
  db: Db,
  input: {
    vendor_id: number;
    quote_ref?: string;
    date?: string;
    valid_until?: string;
    delivery_days?: number;
    notes?: string;
    invoice_type?: 'CASH' | 'CREDIT' | 'BANK_TRANSFER' | 'MULTIPLE';
    /** Credit period in days (Credit invoices only) */
    credit_days?: number | null;
    lines: Array<{ product_id: number; qty: number; unit_rate?: number; gst_rate?: number }>;
  },
) {
  return withTx(db, () => {
    const vendor = db.prepare(`SELECT * FROM vendors WHERE id = ? AND is_active = 1`).get(input.vendor_id) as any;
    if (!vendor) throw new AppError(404, 'NOT_FOUND', 'Active vendor not found.');
    const number = nextSeq(db, 'quotations', 'QT');
    const date = input.date ?? todayISO();
    const inter = vendor.state_code !== COMPANY_STATE_CODE;

    const qRes = db
      .prepare(
        `INSERT INTO quotations (number, vendor_id, quote_ref, date, valid_until, delivery_days, status, notes, total_amount, invoice_type, credit_days)
         VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, 0, ?, ?)`,
      )
      .run(number, vendor.id, (input.quote_ref ?? '').trim(), date, input.valid_until ?? null, input.delivery_days ?? 7, input.notes ?? null, input.invoice_type ?? 'CREDIT',
        (input.invoice_type ?? 'CREDIT') === 'CREDIT' ? input.credit_days ?? null : null);
    const qId = Number(qRes.lastInsertRowid);

    let total = 0;
    for (const l of input.lines) {
      const prod = db.prepare(`SELECT * FROM products WHERE id = ?`).get(l.product_id) as any;
      if (!prod) throw new AppError(400, 'INVALID_PRODUCT', `Product #${l.product_id} not found.`);
      const gstRate = l.gst_rate ?? prod.gst_rate;
      // No rate typed on screen → use the product's standard cost
      const rate = l.unit_rate ?? prod.standard_cost;
      const calc = calcLineTotals(l.qty, rate, gstRate, inter);
      total = round2(total + calc.total);
      db.prepare(`INSERT INTO quotation_lines (quotation_id, product_id, qty, unit_rate, gst_rate, line_total) VALUES (?, ?, ?, ?, ?, ?)`).run(
        qId, prod.id, l.qty, rate, gstRate, calc.total,
      );
    }
    db.prepare(`UPDATE quotations SET total_amount = ? WHERE id = ?`).run(total, qId);
    logAudit(db, 'SUPPLIER_VERIFICATION', 'CREATE_QUOTATION', 'quotation', qId, `Quotation ${number}${input.quote_ref?.trim() ? ` (${input.quote_ref.trim()})` : ''} created for ${vendor.name}.`);
    return getQuotation(db, qId);
  });
}

export function approveQuotation(db: Db, quotationId: number, approvedBy: string) {
  return withTx(db, () => {
    const q = db.prepare(`SELECT * FROM quotations WHERE id = ?`).get(quotationId) as any;
    if (!q) throw new AppError(404, 'NOT_FOUND', 'Quotation not found.');
    if (q.status !== 'DRAFT') throw new AppError(400, 'INVALID_STATUS', `Quotation is already ${q.status}.`);
    const vendor = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(q.vendor_id) as any;
    if (!vendor.verified) {
      throw new AppError(422, 'VENDOR_NOT_VERIFIED', `Verify vendor "${vendor.name}" before approving their quotation.`);
    }
    db.prepare(`UPDATE quotations SET status = 'APPROVED', approved_by = ?, approved_at = datetime('now') WHERE id = ?`).run(approvedBy, quotationId);
    logAudit(db, 'SUPPLIER_VERIFICATION', 'APPROVE_QUOTATION', 'quotation', quotationId, `Quotation ${q.number} approved by ${approvedBy}.`);
    return getQuotation(db, quotationId);
  });
}

export function getQuotation(db: Db, id: number) {
  const q = db.prepare(
    `SELECT q.*, v.name AS vendor_name, v.verified AS vendor_verified FROM quotations q JOIN vendors v ON v.id = q.vendor_id WHERE q.id = ?`,
  ).get(id) as any;
  if (!q) throw new AppError(404, 'NOT_FOUND', 'Quotation not found.');
  q.lines = db.prepare(
    `SELECT ql.*, p.sku, p.name AS product_name, p.category, p.unit, p.hsn_code FROM quotation_lines ql JOIN products p ON p.id = ql.product_id WHERE ql.quotation_id = ?`,
  ).all(id);

  // For the quotation form: full vendor details, tax split per line, totals and the PO made from it
  const vendor = db.prepare(
    `SELECT id, code, name, registration_type, status, gstin, pan, state_code, contact_person, email, phone, address, pincode, payment_terms FROM vendors WHERE id = ?`,
  ).get(q.vendor_id) as any;
  const inter = vendor.state_code !== COMPANY_STATE_CODE;
  const totals = { taxable: 0, cgst: 0, sgst: 0, igst: 0, gst: 0, total: 0 };
  for (const l of q.lines) {
    const c = calcLineTotals(l.qty, l.unit_rate, l.gst_rate, inter);
    Object.assign(l, { taxable: c.taxable, cgst: c.cgst, sgst: c.sgst, igst: c.igst, gst: c.tax });
    totals.taxable = round2(totals.taxable + c.taxable);
    totals.cgst = round2(totals.cgst + c.cgst);
    totals.sgst = round2(totals.sgst + c.sgst);
    totals.igst = round2(totals.igst + c.igst);
    totals.gst = round2(totals.gst + c.tax);
    totals.total = round2(totals.total + c.total);
  }
  q.vendor = vendor;
  q.tax_type = inter ? 'IGST' : 'CGST_SGST';
  q.company_state_code = COMPANY_STATE_CODE;
  q.totals = totals;
  q.purchase_orders = db.prepare(`SELECT id, number, date, status, receipt_status, total_amount FROM purchase_orders WHERE quotation_id = ? ORDER BY id`).all(id);
  return q;
}

/**
 * Rigorously match Purchase Order against an APPROVED quotation:
 * - Vendor must be verified
 * - Quotation must be APPROVED
 * - PO vendor must match quotation vendor
 * - Every PO line must match a quotation line (qty <= quoted qty, unit_rate <= quoted rate)
 */
export function createPurchaseOrderFromQuotation(
  db: Db,
  input: {
    quotation_id: number;
    vendor_id?: number;
    date?: string;
    expected_date?: string;
    notes?: string;
    lines?: Array<{ quotation_line_id: number; qty: number; unit_rate: number }>;
  },
) {
  return withTx(db, () => {
    const q = getQuotation(db, input.quotation_id);
    if (q.status !== 'APPROVED') {
      throw new AppError(422, 'QUOTATION_NOT_APPROVED', `Quotation ${q.number} must be APPROVED before issuing a Purchase Order (current: ${q.status}).`);
    }
    const vendor = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(q.vendor_id) as any;
    if (!vendor.verified) {
      throw new AppError(422, 'VENDOR_NOT_VERIFIED', `Vendor ${vendor.name} is not verified.`);
    }
    if (input.vendor_id && input.vendor_id !== q.vendor_id) {
      throw new AppError(422, 'QUOTATION_MISMATCH', 'PO vendor does not match the approved quotation vendor.');
    }
    const inter = vendor.state_code !== COMPANY_STATE_CODE;
    const requestedLines = input.lines?.length
      ? input.lines
      : q.lines.map((ql: any) => ({ quotation_line_id: ql.id, qty: ql.qty, unit_rate: ql.unit_rate }));

    const number = nextSeq(db, 'purchase_orders', 'PO');
    const poRes = db
      .prepare(
        `INSERT INTO purchase_orders (number, vendor_id, quotation_id, date, expected_date, status, receipt_status, total_amount, notes)
         VALUES (?, ?, ?, ?, ?, 'ISSUED', 'PENDING', 0, ?)`,
      )
      .run(number, vendor.id, q.id, input.date ?? todayISO(), input.expected_date ?? null, input.notes ?? `Matched to ${q.number}`);
    const poId = Number(poRes.lastInsertRowid);

    let total = 0;
    for (const rl of requestedLines) {
      const ql = q.lines.find((x: any) => x.id === rl.quotation_line_id);
      if (!ql) {
        throw new AppError(422, 'QUOTATION_LINE_MISMATCH', `Quotation line #${rl.quotation_line_id} does not belong to quotation ${q.number}.`);
      }
      if (rl.qty > ql.qty) {
        throw new AppError(422, 'PO_EXCEEDS_QUOTATION_QTY', `${ql.product_name}: PO qty (${rl.qty}) exceeds approved quotation qty (${ql.qty}).`);
      }
      if (rl.unit_rate > ql.unit_rate) {
        throw new AppError(422, 'PO_EXCEEDS_QUOTATION_RATE', `${ql.product_name}: PO rate (₹${rl.unit_rate}) exceeds approved quotation rate (₹${ql.unit_rate}).`);
      }
      const calc = calcLineTotals(rl.qty, rl.unit_rate, ql.gst_rate, inter);
      total = round2(total + calc.total);
      db.prepare(
        `INSERT INTO purchase_order_lines (po_id, quotation_line_id, product_id, qty, unit_rate, gst_rate, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(poId, ql.id, ql.product_id, rl.qty, rl.unit_rate, ql.gst_rate, calc.total);
    }
    db.prepare(`UPDATE purchase_orders SET total_amount = ? WHERE id = ?`).run(total, poId);
    db.prepare(`UPDATE quotations SET status = 'CONVERTED' WHERE id = ?`).run(q.id);
    logAudit(db, 'SUPPLIER_VERIFICATION', 'ISSUE_PO', 'purchase_order', poId, `PO ${number} issued against approved quotation ${q.number}.`);
    return getPurchaseOrder(db, poId);
  });
}

export function getPurchaseOrder(db: Db, id: number) {
  const po = db.prepare(
    `SELECT po.*, v.name AS vendor_name, v.gstin AS vendor_gstin, v.verified AS vendor_verified, q.number AS quotation_number
     FROM purchase_orders po
     JOIN vendors v ON v.id = po.vendor_id
     JOIN quotations q ON q.id = po.quotation_id
     WHERE po.id = ?`,
  ).get(id) as any;
  if (!po) throw new AppError(404, 'NOT_FOUND', 'Purchase Order not found.');
  po.lines = db.prepare(
    `SELECT pol.*, p.sku, p.name AS product_name, p.category, p.unit FROM purchase_order_lines pol JOIN products p ON p.id = pol.product_id WHERE pol.po_id = ?`,
  ).all(id);
  return po;
}

// ============================================================================
// STAGE 2: INVENTORY CATEGORIZATION (GRN -> RAW_MATERIAL_STORE / SPARE_PARTS_STORE)
// ============================================================================

export function receiveGrnAndCategorize(
  db: Db,
  input: {
    po_id: number;
    date?: string;
    vehicle_no?: string;
    qc_required?: boolean;
    notes?: string;
    lines: Array<{ po_line_id: number; received_qty: number; damaged_qty?: number; rejected_qty?: number }>;
  },
) {
  return withTx(db, () => {
    const po = getPurchaseOrder(db, input.po_id);
    if (po.status === 'CANCELLED') throw new AppError(400, 'INVALID_STATUS', 'Cannot receive against a cancelled PO.');
    const number = nextSeq(db, 'grns', 'GRN');
    const date = input.date ?? todayISO();
    const qcReq = input.qc_required ? 1 : 0;

    const gRes = db
      .prepare(`INSERT INTO grns (number, po_id, vendor_id, date, vehicle_no, qc_required, notes) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(number, po.id, po.vendor_id, date, input.vehicle_no ?? null, qcReq, input.notes ?? null);
    const grnId = Number(gRes.lastInsertRowid);

    for (const l of input.lines) {
      const pol = po.lines.find((x: any) => x.id === l.po_line_id);
      if (!pol) throw new AppError(400, 'INVALID_PO_LINE', `PO line #${l.po_line_id} not found on ${po.number}.`);
      const damaged = l.damaged_qty ?? 0;
      const rejected = l.rejected_qty ?? 0;
      const accepted = round2(l.received_qty - damaged - rejected);
      if (accepted < 0) throw new AppError(400, 'INVALID_QTY', `${pol.product_name}: damaged + rejected cannot exceed received quantity.`);
      const remaining = round2(pol.qty - pol.received_qty);
      if (l.received_qty > remaining) {
        throw new AppError(422, 'OVER_RECEIPT', `${pol.product_name}: receiving ${l.received_qty} exceeds remaining PO qty (${remaining}).`);
      }

      // Systematic categorization by product category
      const assignedStore: StoreLocation = qcReq ? 'QUARANTINE' : targetStoreForCategory(pol.category as ProductCategory);
      const qcStatus = qcReq ? 'PENDING' : 'NA';

      const glRes = db
        .prepare(
          `INSERT INTO grn_lines (grn_id, po_line_id, product_id, category, received_qty, accepted_qty, damaged_qty, rejected_qty, assigned_store, qc_status, unit_rate)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(grnId, pol.id, pol.product_id, pol.category, l.received_qty, accepted, damaged, rejected, assignedStore, qcStatus, pol.unit_rate);
      const glId = Number(glRes.lastInsertRowid);

      if (accepted > 0) {
        adjustStock(db, {
          productId: pol.product_id,
          store: assignedStore,
          delta: accepted,
          movementType: 'GRN_RECEIPT',
          refType: 'GRN',
          refId: grnId,
          refNumber: number,
          notes: `Auto-categorized ${pol.category} -> ${assignedStore}`,
        });
      }
      if (damaged > 0) {
        adjustStock(db, {
          productId: pol.product_id,
          store: 'DAMAGED_HOLD',
          delta: damaged,
          movementType: 'GRN_DAMAGED',
          refType: 'GRN',
          refId: grnId,
          refNumber: number,
          notes: `Damaged on receipt (line #${glId})`,
        });
      }
      db.prepare(`UPDATE purchase_order_lines SET received_qty = received_qty + ? WHERE id = ?`).run(round2(accepted + damaged), pol.id);
    }

    const poTotals = db
      .prepare(`SELECT MIN(CASE WHEN received_qty >= qty THEN 1 ELSE 0 END) AS all_full, MAX(CASE WHEN received_qty > 0 THEN 1 ELSE 0 END) AS any_recv FROM purchase_order_lines WHERE po_id = ?`)
      .get(po.id) as { all_full: number; any_recv: number };
    const receiptStatus = poTotals.all_full ? 'RECEIVED' : poTotals.any_recv ? 'PARTIAL' : 'PENDING';
    const poStatus = poTotals.all_full ? 'RECEIVED' : poTotals.any_recv ? 'PARTIALLY_RECEIVED' : 'ISSUED';
    db.prepare(`UPDATE purchase_orders SET receipt_status = ?, status = ? WHERE id = ?`).run(receiptStatus, poStatus, po.id);

    logAudit(db, 'INVENTORY_CATEGORIZATION', 'POST_GRN', 'grn', grnId, `GRN ${number} received and categorized against ${po.number}.`);
    return getGrn(db, grnId);
  });
}

export function inspectGrnLineQc(db: Db, grnLineId: number, result: 'PASSED' | 'FAILED') {
  return withTx(db, () => {
    const gl = db
      .prepare(`SELECT gl.*, g.number AS grn_number, p.name AS product_name FROM grn_lines gl JOIN grns g ON g.id = gl.grn_id JOIN products p ON p.id = gl.product_id WHERE gl.id = ?`)
      .get(grnLineId) as any;
    if (!gl) throw new AppError(404, 'NOT_FOUND', 'GRN line not found.');
    if (gl.qc_status !== 'PENDING') throw new AppError(400, 'INVALID_STATUS', 'GRN line is not pending QC.');

    const targetStore: StoreLocation = result === 'PASSED' ? targetStoreForCategory(gl.category as ProductCategory) : 'DAMAGED_HOLD';
    if (gl.accepted_qty > 0) {
      adjustStock(db, {
        productId: gl.product_id,
        store: 'QUARANTINE',
        delta: -gl.accepted_qty,
        movementType: 'QC_RELEASE_OUT',
        refType: 'GRN',
        refId: gl.grn_id,
        refNumber: gl.grn_number,
      });
      adjustStock(db, {
        productId: gl.product_id,
        store: targetStore,
        delta: gl.accepted_qty,
        movementType: result === 'PASSED' ? 'QC_PASS_SORT' : 'QC_FAIL_HOLD',
        refType: 'GRN',
        refId: gl.grn_id,
        refNumber: gl.grn_number,
        notes: `${gl.product_name} -> ${targetStore}`,
      });
    }
    db.prepare(`UPDATE grn_lines SET qc_status = ?, assigned_store = ? WHERE id = ?`).run(result, targetStore, grnLineId);
    logAudit(db, 'INVENTORY_CATEGORIZATION', `GRN_QC_${result}`, 'grn_line', grnLineId, `GRN line ${gl.product_name} QC ${result} -> ${targetStore}.`);
    return db.prepare(`SELECT * FROM grn_lines WHERE id = ?`).get(grnLineId);
  });
}

export function getGrn(db: Db, id: number) {
  const g = db.prepare(
    `SELECT g.*, po.number AS po_number, v.name AS vendor_name FROM grns g JOIN purchase_orders po ON po.id = g.po_id JOIN vendors v ON v.id = g.vendor_id WHERE g.id = ?`,
  ).get(id) as any;
  if (!g) throw new AppError(404, 'NOT_FOUND', 'GRN not found.');
  g.lines = db.prepare(
    `SELECT gl.*, p.sku, p.name AS product_name, p.unit FROM grn_lines gl JOIN products p ON p.id = gl.product_id WHERE gl.grn_id = ?`,
  ).all(id);
  return g;
}

/** Stage 1 (Invoice Verification) + 3-way match against PO & GRN */
export function verifyAndPostSupplierInvoice(
  db: Db,
  input: {
    po_id: number;
    grn_id?: number;
    vendor_invoice_no: string;
    invoice_date?: string;
    lines: Array<{ grn_line_id: number; qty: number; unit_rate: number }>;
  },
) {
  return withTx(db, () => {
    const po = getPurchaseOrder(db, input.po_id);
    const vendor = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(po.vendor_id) as any;
    if (!vendor.verified) throw new AppError(422, 'VENDOR_NOT_VERIFIED', 'Vendor must be verified.');

    const invDate = input.invoice_date ?? todayISO();
    const fy = fyLabel(invDate);
    const dup = db
      .prepare(`SELECT number FROM supplier_invoices WHERE vendor_id = ? AND lower(vendor_invoice_no) = lower(?) AND fiscal_year = ? AND status = 'POSTED'`)
      .get(vendor.id, input.vendor_invoice_no.trim(), fy) as { number: string } | undefined;
    if (dup) {
      throw new AppError(409, 'DUPLICATE_INVOICE', `Vendor invoice "${input.vendor_invoice_no}" is already verified & posted as ${dup.number} in FY ${fy}.`);
    }

    const inter = vendor.state_code !== COMPANY_STATE_CODE;
    const number = nextSeq(db, 'supplier_invoices', 'BILL');
    const invRes = db
      .prepare(
        `INSERT INTO supplier_invoices (number, vendor_id, po_id, grn_id, vendor_invoice_no, fiscal_year, invoice_date, taxable_total, cgst_total, sgst_total, igst_total, total_amount, outstanding_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0)`,
      )
      .run(number, vendor.id, po.id, input.grn_id ?? null, input.vendor_invoice_no.trim(), fy, invDate);
    const invId = Number(invRes.lastInsertRowid);

    let taxableTotal = 0, cgstTotal = 0, sgstTotal = 0, igstTotal = 0, grandTotal = 0;
    for (const l of input.lines) {
      const gl = db
        .prepare(`SELECT gl.*, p.name AS product_name, pol.gst_rate FROM grn_lines gl JOIN products p ON p.id = gl.product_id JOIN purchase_order_lines pol ON pol.id = gl.po_line_id WHERE gl.id = ?`)
        .get(l.grn_line_id) as any;
      if (!gl) throw new AppError(400, 'INVALID_GRN_LINE', `GRN line #${l.grn_line_id} not found.`);
      const unbilled = round2(gl.accepted_qty + gl.damaged_qty - gl.billed_qty);
      if (l.qty > unbilled) {
        throw new AppError(422, 'THREE_WAY_QTY_MISMATCH', `${gl.product_name}: billed qty (${l.qty}) exceeds unbilled GRN qty (${unbilled}).`);
      }
      if (l.unit_rate > gl.unit_rate) {
        throw new AppError(422, 'THREE_WAY_RATE_MISMATCH', `${gl.product_name}: invoice rate (₹${l.unit_rate}) exceeds PO/GRN rate (₹${gl.unit_rate}).`);
      }
      const calc = calcLineTotals(l.qty, l.unit_rate, gl.gst_rate, inter);
      taxableTotal = round2(taxableTotal + calc.taxable);
      cgstTotal = round2(cgstTotal + calc.cgst);
      sgstTotal = round2(sgstTotal + calc.sgst);
      igstTotal = round2(igstTotal + calc.igst);
      grandTotal = round2(grandTotal + calc.total);

      db.prepare(
        `INSERT INTO supplier_invoice_lines (invoice_id, grn_line_id, product_id, qty, unit_rate, gst_rate, taxable_value, cgst, sgst, igst, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(invId, gl.id, gl.product_id, l.qty, l.unit_rate, gl.gst_rate, calc.taxable, calc.cgst, calc.sgst, calc.igst, calc.total);
      db.prepare(`UPDATE grn_lines SET billed_qty = billed_qty + ? WHERE id = ?`).run(l.qty, gl.id);
    }

    db.prepare(
      `UPDATE supplier_invoices SET taxable_total = ?, cgst_total = ?, sgst_total = ?, igst_total = ?, total_amount = ?, outstanding_amount = ? WHERE id = ?`,
    ).run(taxableTotal, cgstTotal, sgstTotal, igstTotal, grandTotal, grandTotal, invId);

    logAudit(db, 'SUPPLIER_VERIFICATION', 'VERIFY_INVOICE', 'supplier_invoice', invId, `Invoice ${input.vendor_invoice_no} (${number}) passed 3-way match for ₹${grandTotal}.`);
    return db.prepare(`SELECT * FROM supplier_invoices WHERE id = ?`).get(invId);
  });
}

// ============================================================================
// STAGE 3: PRODUCTION INTEGRATION (LINE ROUTING, SFG QC, FG COMPLIANCE)
// ============================================================================

export function createProductionOrder(
  db: Db,
  input: {
    line_id: number;
    fg_product_id: number;
    planned_qty: number;
    materials: Array<{ product_id: number; required_qty: number }>;
    notes?: string;
  },
) {
  return withTx(db, () => {
    const line = db.prepare(`SELECT * FROM production_lines WHERE id = ? AND is_active = 1`).get(input.line_id) as any;
    if (!line) throw new AppError(404, 'NOT_FOUND', 'Active production line not found.');
    const fg = db.prepare(`SELECT * FROM products WHERE id = ? AND category IN ('FINISHED_GOOD','SEMI_FINISHED')`).get(input.fg_product_id) as any;
    if (!fg) throw new AppError(400, 'INVALID_PRODUCT', 'Target product must be FINISHED_GOOD or SEMI_FINISHED.');
    const number = nextSeq(db, 'production_orders', 'MO');
    const res = db
      .prepare(`INSERT INTO production_orders (number, line_id, fg_product_id, planned_qty, notes) VALUES (?, ?, ?, ?, ?)`)
      .run(number, line.id, fg.id, input.planned_qty, input.notes ?? null);
    const orderId = Number(res.lastInsertRowid);
    for (const m of input.materials) {
      db.prepare(`INSERT INTO production_order_materials (order_id, product_id, required_qty) VALUES (?, ?, ?)`).run(orderId, m.product_id, m.required_qty);
    }
    logAudit(db, 'PRODUCTION_INTEGRATION', 'CREATE_MO', 'production_order', orderId, `Production Order ${number} assigned to ${line.name}.`);
    return getProductionOrder(db, orderId);
  });
}

export function issueMaterialsToLine(
  db: Db,
  orderId: number,
  lines?: Array<{ product_id: number; qty: number }>,
) {
  return withTx(db, () => {
    const mo = getProductionOrder(db, orderId);
    if (!['PLANNED', 'MATERIALS_ISSUED', 'IN_PROGRESS'].includes(mo.status)) {
      throw new AppError(400, 'INVALID_STATUS', `Cannot issue materials in status ${mo.status}.`);
    }
    const toIssue = lines?.length
      ? lines
      : mo.materials.map((m: any) => ({ product_id: m.product_id, qty: round2(m.required_qty - m.issued_qty) })).filter((x: any) => x.qty > 0);
    if (!toIssue.length) throw new AppError(400, 'NOTHING_TO_ISSUE', 'No material quantities to issue.');

    for (const item of toIssue) {
      const mat = mo.materials.find((m: any) => m.product_id === item.product_id);
      if (!mat) throw new AppError(400, 'NOT_IN_ORDER', `Product #${item.product_id} is not in this production order.`);
      adjustStock(db, {
        productId: item.product_id,
        store: 'RAW_MATERIAL_STORE',
        delta: -item.qty,
        movementType: 'PRODUCTION_ISSUE_OUT',
        refType: 'PRODUCTION_ORDER',
        refId: mo.id,
        refNumber: mo.number,
        notes: `Routed to ${mo.line_name}`,
      });
      adjustStock(db, {
        productId: item.product_id,
        store: 'WIP_LINE',
        delta: item.qty,
        movementType: 'PRODUCTION_ISSUE_IN',
        refType: 'PRODUCTION_ORDER',
        refId: mo.id,
        refNumber: mo.number,
        notes: `WIP on ${mo.line_name}`,
      });
      db.prepare(`UPDATE production_order_materials SET issued_qty = issued_qty + ? WHERE id = ?`).run(item.qty, mat.id);
    }
    db.prepare(`UPDATE production_orders SET status = 'IN_PROGRESS', started_at = coalesce(started_at, datetime('now')) WHERE id = ?`).run(mo.id);
    logAudit(db, 'PRODUCTION_INTEGRATION', 'ISSUE_TO_LINE', 'production_order', mo.id, `Materials routed to ${mo.line_name} for ${mo.number}.`);
    return getProductionOrder(db, mo.id);
  });
}

export function logSfgQualityCheck(
  db: Db,
  orderId: number,
  input: { stage_name: string; parameter_name: string; min_spec?: number; max_spec?: number; measured_value: number; inspector: string; notes?: string },
) {
  return withTx(db, () => {
    const mo = getProductionOrder(db, orderId);
    if (!['IN_PROGRESS', 'QC_HOLD'].includes(mo.status)) {
      throw new AppError(400, 'INVALID_STATUS', 'SFG quality checks can only be logged while order is IN_PROGRESS or QC_HOLD.');
    }
    const minOk = input.min_spec === undefined || input.min_spec === null || input.measured_value >= input.min_spec;
    const maxOk = input.max_spec === undefined || input.max_spec === null || input.measured_value <= input.max_spec;
    const result = minOk && maxOk ? 'PASS' : 'FAIL';

    db.prepare(
      `INSERT INTO sfg_qc_checks (order_id, stage_name, parameter_name, min_spec, max_spec, measured_value, result, inspector, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(mo.id, input.stage_name, input.parameter_name, input.min_spec ?? null, input.max_spec ?? null, input.measured_value, result, input.inspector, input.notes ?? null);

    if (result === 'FAIL') {
      db.prepare(`UPDATE production_orders SET status = 'QC_HOLD' WHERE id = ?`).run(mo.id);
    } else if (mo.status === 'QC_HOLD') {
      db.prepare(`UPDATE production_orders SET status = 'IN_PROGRESS' WHERE id = ?`).run(mo.id);
    }
    logAudit(db, 'PRODUCTION_INTEGRATION', `SFG_QC_${result}`, 'production_order', mo.id, `SFG check [${input.stage_name} - ${input.parameter_name}] = ${input.measured_value} (${result}).`);
    return getProductionOrder(db, mo.id);
  });
}

export function completeProductionWithCompliance(
  db: Db,
  orderId: number,
  input: {
    good_qty: number;
    rejected_qty?: number;
    standard_code: string;
    inspector: string;
    consumed_materials?: Array<{ product_id: number; consumed_qty: number }>;
    notes?: string;
  },
) {
  return withTx(db, () => {
    const mo = getProductionOrder(db, orderId);
    if (mo.status === 'QC_HOLD') {
      throw new AppError(422, 'SFG_QC_HOLD', 'Resolve failed Semi-Finished Goods QC checks before completing production.');
    }
    if (mo.status !== 'IN_PROGRESS') {
      throw new AppError(400, 'INVALID_STATUS', `Order must be IN_PROGRESS to complete (current: ${mo.status}).`);
    }
    if (!mo.sfg_checks.length || !mo.sfg_checks.some((c: any) => c.result === 'PASS')) {
      throw new AppError(422, 'SFG_QC_REQUIRED', 'At least one passing Semi-Finished Goods QC check is required before finished goods compliance.');
    }

    // Consume WIP materials (any unconsumed stays in WIP_LINE as surplus eligible for reallocation)
    for (const m of mo.materials) {
      const override = input.consumed_materials?.find((x) => x.product_id === m.product_id);
      const consumeQty = override ? override.consumed_qty : m.issued_qty;
      if (consumeQty > m.issued_qty) {
        throw new AppError(422, 'CONSUME_GT_ISSUED', `Consumed qty (${consumeQty}) cannot exceed issued qty (${m.issued_qty}).`);
      }
      if (consumeQty > 0) {
        adjustStock(db, {
          productId: m.product_id,
          store: 'WIP_LINE',
          delta: -consumeQty,
          movementType: 'PRODUCTION_CONSUME',
          refType: 'PRODUCTION_ORDER',
          refId: mo.id,
          refNumber: mo.number,
        });
        db.prepare(`UPDATE production_order_materials SET consumed_qty = ? WHERE id = ?`).run(consumeQty, m.id);
      }
    }

    const rejected = input.rejected_qty ?? 0;
    const result = input.good_qty > 0 ? 'COMPLIANT' : 'NON_COMPLIANT';
    db.prepare(
      `INSERT INTO fg_compliance_checks (order_id, standard_code, inspector, passed_qty, rejected_qty, result, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(mo.id, input.standard_code, input.inspector, input.good_qty, rejected, result, input.notes ?? null);

    if (input.good_qty > 0) {
      adjustStock(db, {
        productId: mo.fg_product_id,
        store: 'FINISHED_GOODS_STORE',
        delta: input.good_qty,
        movementType: 'PRODUCTION_OUTPUT',
        refType: 'PRODUCTION_ORDER',
        refId: mo.id,
        refNumber: mo.number,
        notes: `Compliant under ${input.standard_code}`,
      });
    }
    if (rejected > 0) {
      adjustStock(db, {
        productId: mo.fg_product_id,
        store: 'DAMAGED_HOLD',
        delta: rejected,
        movementType: 'PRODUCTION_REJECT',
        refType: 'PRODUCTION_ORDER',
        refId: mo.id,
        refNumber: mo.number,
      });
    }

    db.prepare(
      `UPDATE production_orders SET status = 'COMPLETED', produced_qty = ?, rejected_qty = ?, fg_compliance_status = ?, completed_at = datetime('now') WHERE id = ?`,
    ).run(input.good_qty, rejected, result, mo.id);

    logAudit(db, 'PRODUCTION_INTEGRATION', 'COMPLETE_MO', 'production_order', mo.id, `MO ${mo.number} completed (${input.good_qty} compliant under ${input.standard_code}).`);
    return getProductionOrder(db, mo.id);
  });
}

export function getProductionOrder(db: Db, id: number) {
  const mo = db.prepare(
    `SELECT mo.*, pl.code AS line_code, pl.name AS line_name, p.sku AS fg_sku, p.name AS fg_name
     FROM production_orders mo
     JOIN production_lines pl ON pl.id = mo.line_id
     JOIN products p ON p.id = mo.fg_product_id
     WHERE mo.id = ?`,
  ).get(id) as any;
  if (!mo) throw new AppError(404, 'NOT_FOUND', 'Production Order not found.');
  mo.materials = db.prepare(
    `SELECT pom.*, p.sku, p.name AS product_name, p.unit FROM production_order_materials pom JOIN products p ON p.id = pom.product_id WHERE pom.order_id = ?`,
  ).all(id);
  mo.sfg_checks = db.prepare(`SELECT * FROM sfg_qc_checks WHERE order_id = ? ORDER BY checked_at DESC, id DESC`).all(id);
  mo.fg_checks = db.prepare(`SELECT * FROM fg_compliance_checks WHERE order_id = ? ORDER BY checked_at DESC, id DESC`).all(id);
  return mo;
}

// ============================================================================
// STAGE 4: STOCK MANAGEMENT (SURPLUS REALLOCATION & VENDOR RETURNS)
// ============================================================================

export function reallocateSurplusToSpareStore(
  db: Db,
  input: {
    product_id: number;
    from_store: 'WIP_LINE' | 'RAW_MATERIAL_STORE';
    qty: number;
    production_order_id?: number;
    reason: string;
    created_by?: string;
  },
) {
  return withTx(db, () => {
    const number = nextSeq(db, 'stock_reallocations', 'REAL');
    const res = db
      .prepare(
        `INSERT INTO stock_reallocations (number, product_id, from_store, to_store, qty, production_order_id, reason, created_by)
         VALUES (?, ?, ?, 'SPARE_PARTS_STORE', ?, ?, ?, ?)`,
      )
      .run(number, input.product_id, input.from_store, input.qty, input.production_order_id ?? null, input.reason, input.created_by ?? 'Store Manager');
    const id = Number(res.lastInsertRowid);

    adjustStock(db, {
      productId: input.product_id,
      store: input.from_store,
      delta: -input.qty,
      movementType: 'SURPLUS_REALLOC_OUT',
      refType: 'REALLOCATION',
      refId: id,
      refNumber: number,
      notes: input.reason,
    });
    adjustStock(db, {
      productId: input.product_id,
      store: 'SPARE_PARTS_STORE',
      delta: input.qty,
      movementType: 'SURPLUS_REALLOC_IN',
      refType: 'REALLOCATION',
      refId: id,
      refNumber: number,
      notes: input.reason,
    });

    if (input.production_order_id) {
      db.prepare(`UPDATE production_order_materials SET reallocated_qty = reallocated_qty + ? WHERE order_id = ? AND product_id = ?`).run(
        input.qty, input.production_order_id, input.product_id,
      );
    }

    logAudit(db, 'STOCK_MANAGEMENT', 'SURPLUS_REALLOCATION', 'stock_reallocation', id, `Reallocated ${input.qty} from ${input.from_store} to SPARE_PARTS_STORE (${number}).`);
    return db.prepare(`SELECT * FROM stock_reallocations WHERE id = ?`).get(id);
  });
}

export function createVendorReturn(
  db: Db,
  input: {
    vendor_id: number;
    invoice_id?: number;
    grn_id?: number;
    date?: string;
    reason: string;
    lines: Array<{ product_id: number; from_store: 'DAMAGED_HOLD' | 'QUARANTINE' | 'RAW_MATERIAL_STORE' | 'SPARE_PARTS_STORE'; qty: number; unit_rate: number; gst_rate?: number }>;
  },
) {
  return withTx(db, () => {
    const vendor = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(input.vendor_id) as any;
    if (!vendor) throw new AppError(404, 'NOT_FOUND', 'Vendor not found.');
    const inter = vendor.state_code !== COMPANY_STATE_CODE;
    const number = nextSeq(db, 'vendor_returns', 'PR');
    const dnNo = nextSeq(db, 'vendor_returns', 'DN');
    const date = input.date ?? todayISO();

    const rRes = db
      .prepare(`INSERT INTO vendor_returns (number, debit_note_no, vendor_id, invoice_id, grn_id, date, reason, total_amount) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`)
      .run(number, dnNo, vendor.id, input.invoice_id ?? null, input.grn_id ?? null, date, input.reason);
    const retId = Number(rRes.lastInsertRowid);

    let total = 0;
    for (const l of input.lines) {
      const prod = db.prepare(`SELECT * FROM products WHERE id = ?`).get(l.product_id) as any;
      if (!prod) throw new AppError(400, 'INVALID_PRODUCT', `Product #${l.product_id} not found.`);
      const gstRate = l.gst_rate ?? prod.gst_rate;
      const calc = calcLineTotals(l.qty, l.unit_rate, gstRate, inter);
      total = round2(total + calc.total);

      adjustStock(db, {
        productId: l.product_id,
        store: l.from_store,
        delta: -l.qty,
        movementType: 'VENDOR_RETURN',
        refType: 'VENDOR_RETURN',
        refId: retId,
        refNumber: number,
        notes: `${dnNo}: ${input.reason}`,
      });

      db.prepare(
        `INSERT INTO vendor_return_lines (return_id, product_id, from_store, qty, unit_rate, gst_rate, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(retId, l.product_id, l.from_store, l.qty, l.unit_rate, gstRate, calc.total);
    }

    db.prepare(`UPDATE vendor_returns SET total_amount = ? WHERE id = ?`).run(total, retId);
    if (input.invoice_id) {
      db.prepare(`UPDATE supplier_invoices SET outstanding_amount = MAX(0, round(outstanding_amount - ?, 2)) WHERE id = ?`).run(total, input.invoice_id);
    }
    logAudit(db, 'STOCK_MANAGEMENT', 'VENDOR_RETURN', 'vendor_return', retId, `Vendor return ${number} / ${dnNo} posted for ₹${total}.`);
    return db.prepare(`SELECT * FROM vendor_returns WHERE id = ?`).get(retId);
  });
}
