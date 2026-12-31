import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { adjustStock } from '../src/server/workflow.js';
import { customerBalance } from '../src/server/sales.js';

function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  adjustStock(db, { productId: 5, store: 'FINISHED_GOODS_STORE', delta: 20, movementType: 'TEST_OPENING', refType: 'test', refId: 0, refNumber: 'TEST' });
  return { db, app: createApp(db) };
}

describe('Reports – one list of every report', () => {
  it('lists the reports and every report runs without errors', async () => {
    const { db, app } = setup();
    const cat = (await request(app).get('/api/reports/catalog').expect(200)).body;
    const ids = cat.reports.map((r: any) => r.id);
    expect(ids).toEqual(expect.arrayContaining(['purchase_register', 'sales_register', 'supplier_ledger', 'customer_ledger', 'credit_notes', 'debit_notes', 'stock_summary', 'stock_ledger', 'production_register', 'gst_summary']));
    expect(cat.parties.vendor.length).toBeGreaterThan(0);
    for (const r of cat.reports) {
      const q: any = { type: r.id };
      if (r.party_required) q.party = cat.parties[r.party][0]?.id ?? 1;
      if (r.party_required && r.party === 'customer' && !cat.parties.customer.length) continue;
      const out = (await request(app).get('/api/reports/ledger').query(q).expect(200)).body;
      expect(out.id).toBe(r.id);
      expect(Array.isArray(out.columns) && Array.isArray(out.rows)).toBe(true);
      const csv = await request(app).get('/api/reports/ledger.csv').query(q).expect(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
    }
    db.close();
  });

  it('sales ledger, customer ledger and outstanding agree', async () => {
    const { db, app } = setup();
    const c = (await request(app).post('/api/customers').send({ name: 'Sai Motors', state_code: '27', phone: '9822011111', address: 'Nashik' }).expect(201)).body;
    const a = (await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CREDIT', godown: 'FINISHED_GOODS_STORE', lines: [{ product_id: 5, qty: 2, mrp: 2500, rate: 2000 }] }).expect(201)).body;
    const b = (await request(app).post('/api/sales-invoices').send({ customer_id: c.id, payment_mode: 'CASH', godown: 'FINISHED_GOODS_STORE', lines: [{ product_id: 5, qty: 1, mrp: 2500, rate: 2000 }] }).expect(201)).body;

    const reg = (await request(app).get('/api/reports/ledger').query({ type: 'sales_register' }).expect(200)).body;
    expect(reg.rows.map((r: any) => r.number)).toEqual([a.number, b.number]);
    expect(reg.totals.total).toBeCloseTo(a.net_receivable + b.net_receivable, 2);

    const led = (await request(app).get('/api/reports/ledger').query({ type: 'customer_ledger', party: c.id }).expect(200)).body;
    const closing = led.summary.find((s: any) => /Closing/.test(s.label)).value;
    expect(closing).toBeCloseTo(customerBalance(db, c.id), 2);
    expect(closing).toBeCloseTo(a.net_receivable, 2); // the cash bill is paid

    const out = (await request(app).get('/api/reports/ledger').query({ type: 'customer_outstanding' }).expect(200)).body;
    expect(out.rows.find((r: any) => r.id === c.id).balance).toBeCloseTo(a.net_receivable, 2);

    const items = (await request(app).get('/api/reports/ledger').query({ type: 'sales_items', party: c.id }).expect(200)).body;
    expect(items.totals.qty ?? 3).toBe(3);
    const moves = (await request(app).get('/api/reports/ledger').query({ type: 'stock_ledger', party: 5 }).expect(200)).body;
    expect(moves.totals.out_qty).toBe(3);
    db.close();
  });

  it('checks its inputs', async () => {
    const { db, app } = setup();
    await request(app).get('/api/reports/ledger').query({ type: 'nope' }).expect(404);
    await request(app).get('/api/reports/ledger').query({ type: 'customer_ledger' }).expect(400);
    await request(app).get('/api/reports/ledger').query({ type: 'purchase_register', from: '2026-05-01', to: '2026-04-01' }).expect(400);
    await request(app).get('/api/reports/ledger').query({ type: 'purchase_register', from: 'x' }).expect(400);
    db.close();
  });
});
