import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { adjustStock } from '../src/server/workflow.js';

function setup() {
  const db = createDatabase(':memory:');
  const ins = db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code, gst_rate) VALUES (?, ?, ?, ?, '8471', 18)`);
  const raw = Number(ins.run('PP01', 'Polypropylene', 'RAW_MATERIAL', 'KG').lastInsertRowid);
  const box = Number(ins.run('SB01', 'Soap box', 'FINISHED_GOOD', 'PCS').lastInsertRowid);
  adjustStock(db, { productId: raw, store: 'RAW_MATERIAL_STORE', delta: 100, movementType: 'TEST_OPENING', refType: 'test', refId: 0, refNumber: 'TEST' });
  const stock = (p: number, s: string) => Number((db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(p, s) as any)?.qty ?? 0);
  const app = createApp(db);
  const make = (qty: number, used: number) => request(app).post('/api/manufacturing/journals').send({ product_id: box, qty, quote_total: 100, components: [{ product_id: raw, qty: used, rate: 10, gst_rate: 18 }] });
  return { db, app, raw, box, stock, make };
}

describe('Production bill – edit and delete', () => {
  it('delete puts stock back and the next bill reuses the number (no gaps)', async () => {
    const { db, app, raw, box, stock, make } = setup();
    const a = (await make(5, 10).expect(201)).body;
    const b = (await make(5, 10).expect(201)).body;
    const c = (await make(5, 10).expect(201)).body;
    expect([a.number, b.number, c.number].map((n: string) => n.slice(-4))).toEqual(['0001', '0002', '0003']);
    expect([stock(raw, 'RAW_MATERIAL_STORE'), stock(box, 'FINISHED_GOODS_STORE')]).toEqual([70, 15]);

    expect((await request(app).delete(`/api/manufacturing/journals/${b.id}`).expect(200)).body.deleted).toBe(b.number);
    expect([stock(raw, 'RAW_MATERIAL_STORE'), stock(box, 'FINISHED_GOODS_STORE')]).toEqual([80, 10]);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM stock_ledger WHERE ref_type = 'mfg_journal' AND ref_id = ?`).get(b.id) as any).n).toBe(0);
    expect((await request(app).get('/api/manufacturing/options').expect(200)).body.next_number).toBe(b.number);
    const d = (await make(2, 4).expect(201)).body;
    expect(d.number).toBe(b.number); // 0002 used again
    expect((await make(1, 1).expect(201)).body.number.slice(-4)).toBe('0004');
    await request(app).delete(`/api/manufacturing/journals/${b.id}`).expect(404);
    db.close();
  });

  it('edit keeps the number and re-does the stock', async () => {
    const { db, app, raw, box, stock, make } = setup();
    const a = (await make(5, 10).expect(201)).body;
    const e = (await request(app).put(`/api/manufacturing/journals/${a.id}`).send({
      product_id: box, qty: 8, quote_total: 200, discount_type: 'PCT', discount_value: 10, components: [{ product_id: raw, qty: 20, rate: 10, gst_rate: 5 }],
    }).expect(200)).body;
    expect(e).toMatchObject({ number: a.number, qty: 8, quote_total: 200, components_cost: 200, discount_amount: 20, taxable_value: 180, gst_amount: 9, total_amount: 189 });
    expect([stock(raw, 'RAW_MATERIAL_STORE'), stock(box, 'FINISHED_GOODS_STORE')]).toEqual([80, 8]);
    expect((await request(app).get('/api/manufacturing/journals').expect(200)).body).toHaveLength(1);
    // a failed edit changes nothing
    await request(app).put(`/api/manufacturing/journals/${e.id}`).send({ product_id: box, qty: 1, components: [{ product_id: raw, qty: 500, rate: 10 }] }).expect(422);
    expect([stock(raw, 'RAW_MATERIAL_STORE'), stock(box, 'FINISHED_GOODS_STORE')]).toEqual([80, 8]);
    db.close();
  });

  it('refuses to delete when the product made has already been used', async () => {
    const { db, app, box, stock, make } = setup();
    const a = (await make(5, 10).expect(201)).body;
    adjustStock(db, { productId: box, store: 'FINISHED_GOODS_STORE', delta: -3, movementType: 'TEST_SALE', refType: 'test', refId: 0, refNumber: 'TEST' });
    const r = await request(app).delete(`/api/manufacturing/journals/${a.id}`).expect(422);
    expect(r.body.error.message).toMatch(/only 2 PCS is left/);
    expect(stock(box, 'FINISHED_GOODS_STORE')).toBe(2);
    db.close();
  });
});
