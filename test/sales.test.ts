import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { adjustStock } from '../src/server/workflow.js';

function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  // Put 20 finished goods (HD01, product 5) in the finished goods store to sell
  adjustStock(db, { productId: 5, store: 'FINISHED_GOODS_STORE', delta: 20, movementType: 'TEST_OPENING', refType: 'test', refId: 0, refNumber: 'TEST' });
  return { db, app: createApp(db) };
}

/** 2A. Receive Goods: everything on the bill arrived and goes to its usual warehouse. */
async function receiveAll(app: any, entryId: number) {
  const v = (await request(app).get('/api/receipts/pending').expect(200)).body.find((x: any) => x.lines.some((l: any) => l.entry_id === entryId));
  return request(app).post('/api/receipts').send({
    vendor_id: v.vendor_id,
    lines: v.lines.filter((l: any) => l.entry_id === entryId).map((l: any) => ({ pe_line_id: l.id, received_qty: l.qty, store: l.default_store })),
  }).expect(201);
}

const LOCAL = { name: 'Sai Motors', state_code: '27', phone: '9822011111', address: 'Nashik' };
const OUTSIDE = { name: 'Karnataka Pumps', state_code: '29', phone: '9845011111', gstin: '29AABCU9603R1ZJ' };

describe('Sales – customers and sales entry', () => {
  it('adds customers with checks and an automatic code', async () => {
    const { db, app } = setup();
    const c1 = await request(app).post('/api/customers').send(LOCAL).expect(201);
    expect(c1.body.code).toBe('CUST-001');
    await request(app).post('/api/customers').send({ ...LOCAL, phone: '' }).expect(400);
    await request(app).post('/api/customers').send({ ...LOCAL, gstin: '27AABCU9603R1ZM' }).expect(400); // bad checksum
    await request(app).post('/api/customers').send({ ...LOCAL, gstin: '29AABCU9603R1ZJ' }).expect(400); // GSTIN state ≠ 27
    await request(app).post('/api/customers').send({ ...LOCAL, pincode: '12' }).expect(400);
    await request(app).post('/api/customers').send({ ...LOCAL, code: 'CUST-001' }).expect(409);
    const list = await request(app).get('/api/customers').expect(200);
    expect(list.body).toHaveLength(1);
    db.close();
  });

  it('makes a same-state sales invoice (CGST+SGST), takes stock out and shows the customer balance', async () => {
    const { db, app } = setup();
    const c = (await request(app).post('/api/customers').send(LOCAL).expect(201)).body;
    const inv = await request(app).post('/api/sales-invoices').send({
      customer_id: c.id, payment_mode: 'CREDIT', godown: 'FINISHED_GOODS_STORE', freight: 100,
      lines: [{ product_id: 5, qty: 4, mrp: 2500, rate: 2000, disc_pct: 10 }],
    }).expect(201);
    const s = inv.body;
    expect(s.number).toMatch(/^SI\//);
    expect(s.invoice_type).toBe('INTRA_STATE');
    // 4 × 2000 = 8000 − 10% = 7200 taxable; 18% GST = 1296 → CGST 648 + SGST 648; +100 freight = 8596
    expect(s.taxable_amount).toBe(7200);
    expect(s.cgst).toBe(648);
    expect(s.sgst).toBe(648);
    expect(s.igst).toBe(0);
    expect(s.net_receivable).toBe(8596);
    expect(s.lines[0].item_code).toBe('HD01');

    const bal = (await request(app).get('/api/stock/balances?store=FINISHED_GOODS_STORE').expect(200)).body;
    expect(bal.find((b: any) => b.product_id === 5).qty).toBe(16);
    const ledger = (await request(app).get('/api/stock/ledger').expect(200)).body;
    expect(ledger.some((l: any) => l.movement_type === 'SALE' && l.qty_delta === -4 && l.ref_number === s.number)).toBe(true);

    expect((await request(app).get(`/api/customers/${c.id}/balance`).expect(200)).body.balance).toBe(8596);

    // Daily report shows the sale with its amount
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const rep = (await request(app).get(`/api/reports/daily?date=${today}`).expect(200)).body;
    const row = rep.rows.find((r: any) => r.section === '5 Sales');
    expect(row.amount).toBe(8596);
    db.close();
  });

  it('uses IGST for another state and refuses selling more than is in stock', async () => {
    const { db, app } = setup();
    const c = (await request(app).post('/api/customers').send(OUTSIDE).expect(201)).body;
    const inv = await request(app).post('/api/sales-invoices').send({
      customer_id: c.id, payment_mode: 'CASH', godown: 'FINISHED_GOODS_STORE', lines: [{ product_id: 5, qty: 1, rate: 1000 }],
    }).expect(201);
    expect(inv.body.invoice_type).toBe('INTER_STATE');
    expect(inv.body.igst).toBe(180);
    expect(inv.body.cgst).toBe(0);

    // 19 left; two rows of the same item add up to 20 → refused, nothing saved
    const r = await request(app).post('/api/sales-invoices').send({
      customer_id: c.id, payment_mode: 'CASH', godown: 'FINISHED_GOODS_STORE',
      lines: [{ product_id: 5, qty: 10, rate: 1000 }, { product_id: 5, qty: 10, rate: 1000 }],
    }).expect(422);
    expect(r.body.error.message).toMatch(/Not enough/);
    // Nothing in the spare parts store
    await request(app).post('/api/sales-invoices').send({
      customer_id: c.id, payment_mode: 'CASH', godown: 'SPARE_PARTS_STORE', lines: [{ product_id: 5, qty: 1, rate: 1000 }],
    }).expect(422);
    expect((await request(app).get('/api/sales-invoices').expect(200)).body).toHaveLength(1);
    // Zero-value bill and missing customer are refused
    await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', godown: 'FINISHED_GOODS_STORE', lines: [{ product_id: 5, qty: 1, rate: 0 }] }).expect(400);
    await request(app).post('/api/sales-invoices').send({ customer_id: 999, payment_mode: 'CASH', godown: 'FINISHED_GOODS_STORE', lines: [{ product_id: 5, qty: 1, rate: 10 }] }).expect(400);
    db.close();
  });
});

describe('Next document number', () => {
  it('shows the next purchase and sales numbers before saving', async () => {
    const { db, app } = setup();
    expect((await request(app).get('/api/next-number/purchase').expect(200)).body.number).toMatch(/^PE\/\d{2}-\d{2}\/0001$/);
    expect((await request(app).get('/api/next-number/sales').expect(200)).body.number).toMatch(/^SI\/\d{2}-\d{2}\/0001$/);
    const c = (await request(app).post('/api/customers').send(LOCAL).expect(201)).body;
    const s = (await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', godown: 'FINISHED_GOODS_STORE', lines: [{ product_id: 5, qty: 1, rate: 100 }] }).expect(201)).body;
    expect(s.number).toMatch(/0001$/);
    expect((await request(app).get('/api/next-number/sales').expect(200)).body.number).toMatch(/0002$/);
    await request(app).get('/api/next-number/other').expect(404);
    db.close();
  });
});

describe('Sales without godown / reverse charge / order date', () => {
  it('takes each item out of the store its purchase put it in', async () => {
    const { db, app } = setup();
    const c = (await request(app).post('/api/customers').send(LOCAL).expect(201)).body;
    // Buy 10 of raw material CR01 (product 1) → raw material store
    const pe = (await request(app).post('/api/purchase-entries').send({
      invoice_no: 'S-P1', invoice_date: '2026-12-01', date: '2026-12-02', vendor_id: 1,
      lines: [{ product_id: 1, qty: 10, rate: 90, gst_rate: 18 }],
    }).expect(201)).body;
    await receiveAll(app, pe.id);
    const rawBefore = (await request(app).get('/api/stock/current/1').expect(200)).body.qty;

    // One bill with a finished good (HD01, product 5) and the raw material – no godown, no reverse charge, no order date
    const inv = (await request(app).post('/api/sales-invoices').send({
      customer_id: c.id, payment_mode: 'CASH',
      lines: [{ product_id: 5, qty: 2, rate: 2000 }, { product_id: 1, qty: 3, rate: 120 }],
    }).expect(201)).body;
    expect(inv.reverse_charge).toBe(false);
    expect(inv.order_date).toBeNull();
    expect(inv.godown).toBe('MULTIPLE');
    expect((await request(app).get('/api/stock/current/5').expect(200)).body.stores.find((s: any) => s.store === 'FINISHED_GOODS_STORE').qty).toBe(18);
    expect((await request(app).get('/api/stock/current/1').expect(200)).body.qty).toBe(rawBefore - 3);

    // Single-store bill records that store; too much is refused with "in stock"
    const one = (await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', lines: [{ product_id: 5, qty: 1, rate: 2000 }] }).expect(201)).body;
    expect(one.godown).toBe('FINISHED_GOODS_STORE');
    const r = await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', lines: [{ product_id: 5, qty: 999, rate: 2000 }] }).expect(422);
    expect(r.body.error.message).toMatch(/Not enough .* in the warehouses/);
    db.close();
  });
});

describe('GSTIN typed in Sales Entry', () => {
  it('is checked, printed on the bill and saved to a customer who had none', async () => {
    const { db, app } = setup();
    const c = (await request(app).post('/api/customers').send(LOCAL).expect(201)).body; // state 27, no GSTIN
    const line = [{ product_id: 5, qty: 1, rate: 1000 }];
    // wrong check digit / other state → refused
    await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', customer_gstin: '27AABCU9603R1ZM', lines: line }).expect(400);
    const st = await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', customer_gstin: '29AABCU9603R1ZJ', lines: line }).expect(400);
    expect(st.body.error.message).toMatch(/does not match/);
    // valid → on the bill, and the customer now has it
    const inv = (await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', customer_gstin: '27aabcu9603r1zn', lines: line }).expect(201)).body;
    expect(inv.customer_gstin).toBe('27AABCU9603R1ZN');
    expect((await request(app).get('/api/customers').expect(200)).body.find((x: any) => x.id === c.id).gstin).toBe('27AABCU9603R1ZN');
    // cleared on one bill → that bill is unregistered, customer keeps the GSTIN
    const b2c = (await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', customer_gstin: '', lines: line }).expect(201)).body;
    expect(b2c.customer_gstin).toBe('');
    // not sent at all → customer's GSTIN
    const dflt = (await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', lines: line }).expect(201)).body;
    expect(dflt.customer_gstin).toBe('27AABCU9603R1ZN');
    db.close();
  });
});

describe('Sales – batch no and expiry from stock', () => {
  it('lists stock by batch from purchase entries and sells from a chosen batch', async () => {
    const { db, app } = setup();
    const pe = await request(app).post('/api/purchase-entries').send({
      invoice_no: 'B-1', invoice_date: '2026-12-01', date: '2026-12-02', vendor_id: 1, payment_mode: 'CREDIT',
      lines: [
        { product_id: 5, qty: 5, mrp: 300, rate: 200, batch_no: 'A1', expiry_date: '2027-01-31' },
        { product_id: 5, qty: 3, mrp: 280, rate: 200, batch_no: 'OLD', expiry_date: '2026-01-31' },
      ],
    }).expect(201);
    // Not sellable until received in 2A
    expect((await request(app).get('/api/stock/batches').expect(200)).body.find((b: any) => b.batch_no === 'A1').qty_left).toBe(0);
    await receiveAll(app, pe.body.id);
    const list = (await request(app).get('/api/stock/batches').expect(200)).body.filter((b: any) => b.product_id === 5);
    expect(list.find((b: any) => b.batch_no === 'A1')).toMatchObject({ expiry_date: '2027-01-31', mrp: 300, qty_in: 5, qty_left: 5 });

    const c = (await request(app).post('/api/customers').send(LOCAL).expect(201)).body;
    const sale = (lines: any[]) => request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', lines });
    expect((await sale([{ product_id: 5, batch_no: 'A1', qty: 6, mrp: 300, rate: 300 }]).expect(422)).body.error.message).toMatch(/batch A1/);
    expect((await sale([{ product_id: 5, batch_no: 'OLD', qty: 1, mrp: 280, rate: 280 }]).expect(422)).body.error.message).toMatch(/expired/);
    await sale([{ product_id: 5, batch_no: 'ZZ', qty: 1, mrp: 280, rate: 280 }]).expect(400);

    const inv = (await sale([{ product_id: 5, batch_no: 'A1', qty: 2, mrp: 300, rate: 300 }]).expect(201)).body;
    expect(inv.lines[0]).toMatchObject({ batch_no: 'A1', expiry_date: '2027-01-31', mrp: 300, rate: 300 });
    const after = (await request(app).get('/api/stock/batches').expect(200)).body.find((b: any) => b.product_id === 5 && b.batch_no === 'A1');
    expect(after).toMatchObject({ qty_sold: 2, qty_left: 3 });
    db.close();
  });
});
