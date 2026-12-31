import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';

describe('4-Stage ERP Purchase & Production Workflow', () => {
  it('enforces end-to-end Supplier Verification -> Categorization -> Production -> Stock Management', async () => {
    const db = createDatabase(':memory:');
    seedDemoData(db);
    const app = createApp(db);

    // 1. STAGE 1: SUPPLIER VERIFICATION
    // Unverified vendor (id=3) cannot have a quotation approved
    const badQuote = await request(app)
      .post('/api/quotations')
      .send({ vendor_id: 3, quote_ref: 'Q-UNVER', credit_days: 30, lines: [{ product_id: 1, qty: 10, unit_rate: 80 }] })
      .expect(201);
    await request(app)
      .post(`/api/quotations/${badQuote.body.id}/approve`)
      .send({ approved_by: 'Purchase Head' })
      .expect(422);

    // Invalid GSTIN checksum rejected
    await request(app)
      .post('/api/vendors')
      .set({ 'X-User-Role': 'PURCHASE_MANAGER', 'X-User-Name': 'Priya' })
      .send({ code: 'V-BAD', name: 'Bad GST', gstin: '27AABCU9603R1ZZ', state_code: '27', email: 'a@b.in', justification: 'test' })
      .expect(400);

    // Approve quotation #1 (Bharat Steel, verified) -> Issue PO
    // (Already seeded as APPROVED id=1 with product 1: 500 KG @ 85, product 3: 25 PCS @ 240)
    const q1 = await request(app).get('/api/quotations/1').expect(200);
    // Quotation form: vendor details, per-line tax split and totals
    expect(q1.body.vendor).toMatchObject({ code: 'VEND-001', name: 'Bharat Steel & Alloys Pvt Ltd', state_code: '27' });
    expect(q1.body.tax_type).toBe('CGST_SGST'); // same state as the company
    expect(q1.body.lines[0]).toMatchObject({ qty: 500, unit_rate: 85, taxable: 42500, cgst: 3825, sgst: 3825, igst: 0 });
    expect(q1.body.totals).toEqual({ taxable: 48500, cgst: 4365, sgst: 4365, igst: 0, gst: 8730, total: 57230 });
    expect(q1.body.purchase_orders).toEqual([]);
    // Attempting to issue PO exceeding quoted rate must fail
    await request(app)
      .post('/api/purchase-orders')
      .send({
        quotation_id: 1,
        lines: [{ quotation_line_id: q1.body.lines[0].id, qty: 100, unit_rate: 95 }],
      })
      .expect(422);

    // Valid PO matched to approved quotation
    const poRes = await request(app)
      .post('/api/purchase-orders')
      .send({ quotation_id: 1 })
      .expect(201);
    const po = poRes.body;
    expect(po.status).toBe('ISSUED');
    expect(po.lines).toHaveLength(2);

    // 2. STAGE 2: INVENTORY CATEGORIZATION
    // Receive PO: 100 KG Raw Material (2 damaged) + 25 PCS Spare Part (0 damaged)
    const rmPoLine = po.lines.find((l: any) => l.category === 'RAW_MATERIAL');
    const spPoLine = po.lines.find((l: any) => l.category === 'SPARE_PART');

    const grnRes = await request(app)
      .post('/api/grns')
      .send({
        po_id: po.id,
        qc_required: false,
        lines: [
          { po_line_id: rmPoLine.id, received_qty: 100, damaged_qty: 2 },
          { po_line_id: spPoLine.id, received_qty: 25, damaged_qty: 0 },
        ],
      })
      .expect(201);
    const grn = grnRes.body;
    const rmGrnLine = grn.lines.find((l: any) => l.category === 'RAW_MATERIAL');
    const spGrnLine = grn.lines.find((l: any) => l.category === 'SPARE_PART');
    expect(rmGrnLine.assigned_store).toBe('RAW_MATERIAL_STORE');
    expect(spGrnLine.assigned_store).toBe('SPARE_PARTS_STORE');

    // Verify Supplier Invoice (3-way match + duplicate invoice block)
    const invRes = await request(app)
      .post('/api/invoices')
      .send({
        po_id: po.id,
        grn_id: grn.id,
        vendor_invoice_no: 'BS/26-27/9001',
        lines: [{ grn_line_id: rmGrnLine.id, qty: 100, unit_rate: 85 }],
      })
      .expect(201);
    expect(invRes.body.verification_status).toBe('VERIFIED');

    // Duplicate invoice number in same FY must be blocked (409)
    await request(app)
      .post('/api/invoices')
      .send({
        po_id: po.id,
        grn_id: grn.id,
        vendor_invoice_no: 'BS/26-27/9001',
        lines: [{ grn_line_id: spGrnLine.id, qty: 25, unit_rate: 240 }],
      })
      .expect(409);

    // 3. STAGE 3: PRODUCTION INTEGRATION
    const moRes = await request(app)
      .post('/api/production/orders')
      .send({
        line_id: 1,
        fg_product_id: 5, // HD01
        planned_qty: 10,
        materials: [{ product_id: 1, required_qty: 50 }],
      })
      .expect(201);
    const mo = moRes.body;

    // Route RM to Production Line (RAW_MATERIAL_STORE -> WIP_LINE)
    await request(app).post(`/api/production/orders/${mo.id}/issue`).send({}).expect(200);

    // Failed SFG QC puts order on QC_HOLD and blocks completion
    await request(app)
      .post(`/api/production/orders/${mo.id}/sfg-qc`)
      .send({ stage_name: 'Stamping', parameter_name: 'Thickness', min_spec: 1.9, max_spec: 2.1, measured_value: 2.3, inspector: 'QC1' })
      .expect(201);

    await request(app)
      .post(`/api/production/orders/${mo.id}/complete`)
      .send({ good_qty: 10, standard_code: 'ISO-9001', inspector: 'QA1' })
      .expect(422);

    // Passing SFG QC clears QC_HOLD -> Complete with FG compliance (consuming 45 KG, leaving 5 KG surplus in WIP_LINE)
    await request(app)
      .post(`/api/production/orders/${mo.id}/sfg-qc`)
      .send({ stage_name: 'Stamping', parameter_name: 'Thickness', min_spec: 1.9, max_spec: 2.1, measured_value: 2.0, inspector: 'QC1' })
      .expect(201);

    const completed = await request(app)
      .post(`/api/production/orders/${mo.id}/complete`)
      .send({
        good_qty: 10,
        standard_code: 'ISO-9001',
        inspector: 'QA1',
        consumed_materials: [{ product_id: 1, consumed_qty: 45 }],
      })
      .expect(200);
    expect(completed.body.status).toBe('COMPLETED');
    expect(completed.body.fg_compliance_status).toBe('COMPLIANT');

    // 4. STAGE 4: STOCK MANAGEMENT
    // Reallocate 5 KG surplus from WIP_LINE -> SPARE_PARTS_STORE
    const realloc = await request(app)
      .post('/api/stock/reallocate')
      .send({
        product_id: 1,
        from_store: 'WIP_LINE',
        qty: 5,
        production_order_id: mo.id,
        reason: 'Surplus shifted to maintenance spare store',
      })
      .expect(201);
    expect(realloc.body.to_store).toBe('SPARE_PARTS_STORE');

    // Vendor return of 2 KG damaged stock from DAMAGED_HOLD
    const ret = await request(app)
      .post('/api/vendor-returns')
      .send({
        vendor_id: 1,
        invoice_id: invRes.body.id,
        grn_id: grn.id,
        reason: 'Damaged sheet edges on receipt',
        lines: [{ product_id: 1, from_store: 'DAMAGED_HOLD', qty: 2, unit_rate: 85 }],
      })
      .expect(201);
    expect(ret.body.debit_note_no).toMatch(/^DN\//);

    // Verify final store balances:
    // Product 1: RAW_MATERIAL_STORE = 98 - 50 = 48; WIP_LINE = 0; SPARE_PARTS_STORE = 5; DAMAGED_HOLD = 0
    // Product 3: SPARE_PARTS_STORE = 25
    // Product 5: FINISHED_GOODS_STORE = 10
    const balances = (await request(app).get('/api/stock/balances').expect(200)).body;
    const findBal = (pid: number, store: string) => balances.find((b: any) => b.product_id === pid && b.store === store)?.qty ?? 0;

    expect(findBal(1, 'RAW_MATERIAL_STORE')).toBe(48);
    expect(findBal(1, 'WIP_LINE')).toBe(0);
    expect(findBal(1, 'SPARE_PARTS_STORE')).toBe(5);
    expect(findBal(1, 'DAMAGED_HOLD')).toBe(0);
    expect(findBal(3, 'SPARE_PARTS_STORE')).toBe(25);
    expect(findBal(5, 'FINISHED_GOODS_STORE')).toBe(10);

    db.close();
  });
});
