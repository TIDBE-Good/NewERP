import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';

function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  return { db, app: createApp(db) };
}
const bill = {
  invoice_no: 'R-1', invoice_date: '2026-12-01', date: '2026-12-02', vendor_id: 1, payment_mode: 'CREDIT',
  lines: [
    { product_id: 1, qty: 10, rate: 90, gst_rate: 18, batch_no: 'CR-B1' }, // raw material
    { product_id: 5, qty: 4, rate: 1000, gst_rate: 18 }, // finished good
  ],
};
const storeQty = async (app: any, pid: number, store: string) =>
  (await request(app).get(`/api/stock/current/${pid}`).expect(200)).body.stores.find((s: any) => s.store === store)?.qty ?? 0;

describe('2A. Receive Goods (GRN) by supplier', () => {
  it('lists the supplier’s products from all waiting purchase entries; arrived / not arrived, approved and damaged go to the right place', async () => {
    const { db, app } = setup();
    const raw0 = await storeQty(app, 1, 'RAW_MATERIAL_STORE');
    const e1 = (await request(app).post('/api/purchase-entries').send(bill).expect(201)).body;
    const e2 = (await request(app).post('/api/purchase-entries').send({ ...bill, invoice_no: 'R-2', lines: [{ product_id: 3, qty: 6, rate: 240, gst_rate: 18 }] }).expect(201)).body;
    expect(e1.receipt_status).toBe('PENDING');
    expect(await storeQty(app, 1, 'RECEIVING')).toBe(10);

    const pending = (await request(app).get('/api/receipts/pending').expect(200)).body;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ vendor_id: 1 });
    const ls = pending[0].lines;
    expect(ls.map((l: any) => [l.pe_number, l.product_id, l.qty])).toEqual([[e1.number, 1, 10], [e1.number, 5, 4], [e2.number, 3, 6]]);
    const [cr, hd, sb] = ls;
    expect(cr).toMatchObject({ batch_no: 'CR-B1', default_store: 'RAW_MATERIAL_STORE' });

    const send = (lines: any[], vendor_id = 1) => request(app).post('/api/receipts').send({ vendor_id, lines });
    // more than billed, half a bill, another supplier and no warehouse are refused
    expect((await send([{ pe_line_id: cr.id, received_qty: 9, damaged_qty: 2, store: 'RAW_MATERIAL_STORE' }, { pe_line_id: hd.id, received_qty: 4, store: 'FINISHED_GOODS_STORE' }]).expect(400)).body.error.message).toMatch(/more than the 10/);
    expect((await send([{ pe_line_id: cr.id, received_qty: 10, store: 'RAW_MATERIAL_STORE' }]).expect(400)).body.error.message).toMatch(/Heavy Duty|as arrived or not arrived/);
    await send([{ pe_line_id: sb.id, received_qty: 6, store: 'SPARE_PARTS_STORE' }], 2).expect(409);
    await send([{ pe_line_id: sb.id, received_qty: 6, store: 'RECEIVING' }]).expect(400);

    // Both bills in one GRN: copper 8 approved + 1 damaged (1 short) to spare parts store; stator not arrived; bearings all approved
    const grn = (await send([
      { pe_line_id: cr.id, received_qty: 8, damaged_qty: 1, store: 'SPARE_PARTS_STORE' },
      { pe_line_id: hd.id, received_qty: 0, damaged_qty: 0, store: 'FINISHED_GOODS_STORE' },
      { pe_line_id: sb.id, received_qty: 6, store: 'SPARE_PARTS_STORE' },
    ]).expect(201)).body;
    expect(grn.number).toMatch(/^GRN\//);
    expect(grn.pe_numbers).toBe(`${e1.number}, ${e2.number}`);
    expect(grn.lines[0]).toMatchObject({ billed_qty: 10, received_qty: 8, damaged_qty: 1, short_qty: 1, store: 'SPARE_PARTS_STORE', batch_no: 'CR-B1' });
    expect(grn.lines[1]).toMatchObject({ received_qty: 0, short_qty: 4 });
    expect(await storeQty(app, 1, 'RECEIVING')).toBe(0);
    expect(await storeQty(app, 1, 'SPARE_PARTS_STORE')).toBe(8);
    expect(await storeQty(app, 1, 'DAMAGED_HOLD')).toBe(1);
    expect(await storeQty(app, 1, 'RAW_MATERIAL_STORE')).toBe(raw0);
    expect(await storeQty(app, 5, 'RECEIVING')).toBe(0);

    expect((await request(app).get('/api/receipts/pending').expect(200)).body).toHaveLength(0);
    await send([{ pe_line_id: cr.id, received_qty: 1, store: 'RAW_MATERIAL_STORE' }]).expect(409);
    expect((await request(app).get('/api/stock/batches').expect(200)).body.find((b: any) => b.batch_no === 'CR-B1').qty_left).toBe(8);
    db.close();
  });

  it('also verifies purchase entries saved before this step (their goods are already in the store)', async () => {
    const { db, app } = setup();
    const e = (await request(app).post('/api/purchase-entries').send({ ...bill, lines: [{ product_id: 1, qty: 10, rate: 90, gst_rate: 18 }] }).expect(201)).body;
    // make it look like an older bill: goods straight in the raw material store
    db.prepare(`UPDATE purchase_entries SET receipt_status = 'RECEIVED' WHERE id = ?`).run(e.id);
    db.prepare(`UPDATE stock_balances SET qty = qty - 10 WHERE product_id = 1 AND store = 'RECEIVING'`).run();
    db.prepare(`INSERT INTO stock_balances (product_id, store, qty) VALUES (1, 'RAW_MATERIAL_STORE', 10) ON CONFLICT(product_id, store) DO UPDATE SET qty = qty + 10`).run();
    const raw = await storeQty(app, 1, 'RAW_MATERIAL_STORE');
    const l = (await request(app).get('/api/receipts/pending').expect(200)).body[0].lines[0];
    expect(l.entry_id).toBe(e.id);
    await request(app).post('/api/receipts').send({ vendor_id: 1, lines: [{ pe_line_id: l.id, received_qty: 7, damaged_qty: 3, store: 'RAW_MATERIAL_STORE' }] }).expect(201);
    expect(await storeQty(app, 1, 'RAW_MATERIAL_STORE')).toBe(raw - 3);
    expect(await storeQty(app, 1, 'DAMAGED_HOLD')).toBe(3);
    // verified → can no longer be edited
    await request(app).put(`/api/purchase-entries/${e.id}`).send({ ...bill, lines: [{ product_id: 1, qty: 5, rate: 90, gst_rate: 18 }] }).expect(422);
    db.close();
  });

  it('lets a waiting bill be edited and does not sell goods still waiting in Receiving', async () => {
    const { db, app } = setup();
    const e = (await request(app).post('/api/purchase-entries').send({ ...bill, lines: [{ product_id: 5, qty: 4, rate: 1000, gst_rate: 18 }] }).expect(201)).body;
    await request(app).put(`/api/purchase-entries/${e.id}`).send({ ...bill, lines: [{ product_id: 5, qty: 6, rate: 1000, gst_rate: 18 }] }).expect(200);
    expect(await storeQty(app, 5, 'RECEIVING')).toBe(6);
    const c = (await request(app).post('/api/customers').send({ name: 'Buyer', state_code: '27', phone: '9822000000' }).expect(201)).body;
    await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', lines: [{ product_id: 5, qty: 1, rate: 1500 }] }).expect(422);
    db.close();
  });
});
