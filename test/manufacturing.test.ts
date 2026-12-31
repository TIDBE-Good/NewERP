import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { adjustStock } from '../src/server/workflow.js';
import { calcMfgBill } from '../src/shared/mfgCalc.js';
import { RAW_MATERIAL_COUNT, seedRawMaterialList } from '../src/server/rawMaterialList.js';

function setup() {
  const db = createDatabase(':memory:');
  const ins = db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code, gst_rate) VALUES (?, ?, ?, ?, '8471', 18)`);
  const cab = Number(ins.run('CB01', 'Cabinet', 'RAW_MATERIAL', 'NOS').lastInsertRowid);
  const mb = Number(ins.run('MB01', 'Motherboard', 'RAW_MATERIAL', 'NOS').lastInsertRowid);
  const pc = Number(ins.run('CS01', 'Computer', 'FINISHED_GOOD', 'NOS').lastInsertRowid);
  const scrap = Number(ins.run('SC01', 'Packing scrap', 'RAW_MATERIAL', 'KG').lastInsertRowid);
  for (const id of [cab, mb]) adjustStock(db, { productId: id, store: 'RAW_MATERIAL_STORE', delta: 5, movementType: 'TEST_OPENING', refType: 'test', refId: 0, refNumber: 'TEST' });
  const stock = (p: number, s: string) => Number((db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(p, s) as any)?.qty ?? 0);
  return { db, app: createApp(db), cab, mb, pc, scrap, stock };
}

describe('3. Production – manufacturing journal', () => {
  it('uses up components, makes the product at its effective cost, and saves a BOM', async () => {
    const { db, app, cab, mb, pc, scrap, stock } = setup();
    const body = {
      product_id: pc, store: 'FINISHED_GOODS_STORE', qty: 2,
      components: [{ product_id: cab, store: 'RAW_MATERIAL_STORE', qty: 2, rate: 4500 }, { product_id: mb, store: 'RAW_MATERIAL_STORE', qty: 2, rate: 12600 }],
      byproducts: [{ product_id: scrap, store: 'DAMAGED_HOLD', qty: 1, cost_pct: 1 }],
      costs: [{ description: 'Installation & Service Charges', amount: 1500 }, { description: 'Labour', pct: 2 }],
      save_bom_name: 'Computer-CS01',
    };
    const j = (await request(app).post('/api/manufacturing/journals').send(body).expect(201)).body;
    // 2×4500 + 2×12600 = 34200; labour 2% = 684 + 1500 → 2184; effective 36384; scrap 1% = 363.84
    expect(j).toMatchObject({ components_cost: 34200, additional_cost: 2184, effective_cost: 36384, byproduct_cost: 363.84, primary_cost: 36020.16, rate: 18010.08, bom_name: 'Computer-CS01' });
    expect(j.number).toMatch(/^MJ\/\d{2}-\d{2}\/0001$/);
    expect([stock(cab, 'RAW_MATERIAL_STORE'), stock(mb, 'RAW_MATERIAL_STORE'), stock(pc, 'FINISHED_GOODS_STORE'), stock(scrap, 'DAMAGED_HOLD')]).toEqual([3, 3, 2, 1]);
    const moves = db.prepare(`SELECT movement_type, COUNT(*) AS n FROM stock_ledger WHERE ref_type = 'mfg_journal' GROUP BY movement_type ORDER BY movement_type`).all();
    expect(moves).toEqual([{ movement_type: 'MFG_BYPRODUCT', n: 1 }, { movement_type: 'MFG_CONSUME', n: 2 }, { movement_type: 'MFG_PRODUCE', n: 1 }]);

    // BOM is offered next time, and the made product now has a cost rate (used by estimates / cost levels)
    const opt = (await request(app).get('/api/manufacturing/options').expect(200)).body;
    expect(opt.boms.map((b: any) => [b.name, b.base_qty, b.lines.length])).toEqual([['Computer-CS01', 2, 2]]);
    expect(opt.rates[pc].last_rate).toBe(18010.08);
    expect(opt.next_number).toMatch(/0002$/);

    // In the daily report under section 3
    const rep = JSON.stringify((await request(app).get(`/api/reports/daily?date=${j.date}`).expect(200)).body);
    expect(rep).toContain('Production (manufacturing journal)');
    db.close();
  });

  it('refuses short stock, self-components, 100% by-product cost and a duplicate BOM name', async () => {
    const { db, app, cab, pc, scrap, stock } = setup();
    const base = { product_id: pc, store: 'FINISHED_GOODS_STORE', qty: 1, components: [{ product_id: cab, store: 'RAW_MATERIAL_STORE', qty: 1, rate: 100 }] };
    const msg = async (b: any, code: number) => (await request(app).post('/api/manufacturing/journals').send(b).expect(code)).body.error.message as string;
    expect(await msg({ ...base, components: [{ ...base.components[0], qty: 9 }] }, 422)).toMatch(/Not enough Cabinet/);
    expect(await msg({ ...base, components: [{ ...base.components[0], product_id: pc }] }, 400)).toMatch(/component of itself/);
    await msg({ ...base, byproducts: [{ product_id: scrap, store: 'DAMAGED_HOLD', qty: 1, cost_pct: 100 }] }, 400);
    expect(await msg({ ...base, components: [] }, 400)).toMatch(/at least one component/);
    expect(await msg({ ...base, costs: [{ description: '', amount: 50 }] }, 400)).toMatch(/type of cost/);
    expect(stock(cab, 'RAW_MATERIAL_STORE')).toBe(5); // nothing moved by the refused journals
    await request(app).post('/api/manufacturing/journals').send({ ...base, save_bom_name: 'PC basic' }).expect(201);
    expect(await msg({ ...base, save_bom_name: 'pc BASIC' }, 409)).toMatch(/already exists/);
    expect(stock(cab, 'RAW_MATERIAL_STORE')).toBe(4); // the duplicate-BOM journal was rolled back too
    db.close();
  });

  it('simple production: no godowns given – raw material taken from wherever it is, product to its usual store', async () => {
    const { db, app, cab, mb, pc, stock } = setup();
    // 3 more cabinets sit in the spare parts store: 5 + 3 = 8 in stock
    adjustStock(db, { productId: cab, store: 'SPARE_PARTS_STORE', delta: 3, movementType: 'TEST_OPENING', refType: 'test', refId: 0, refNumber: 'TEST' });
    const j = (await request(app).post('/api/manufacturing/journals').send({
      product_id: pc, qty: 7, components: [{ product_id: cab, qty: 7, rate: 100 }, { product_id: mb, qty: 2.5, rate: 40 }],
    }).expect(201)).body;
    expect(j).toMatchObject({ store: 'FINISHED_GOODS_STORE', components_cost: 800, rate: 114.29 });
    // usual store (raw material) emptied first, the rest from spare parts
    expect([stock(cab, 'RAW_MATERIAL_STORE'), stock(cab, 'SPARE_PARTS_STORE'), stock(mb, 'RAW_MATERIAL_STORE'), stock(pc, 'FINISHED_GOODS_STORE')]).toEqual([0, 1, 2.5, 7]);
    const listed = (await request(app).get('/api/manufacturing/journals').expect(200)).body[0];
    expect(listed.components).toBe(2); // cabinet counted once though taken from two stores
    const more = await request(app).post('/api/manufacturing/journals').send({ product_id: pc, qty: 1, components: [{ product_id: cab, qty: 2, rate: 100 }] }).expect(422);
    expect(more.body.error.message).toMatch(/in stock 1 NOS, needed 2 NOS/);
    db.close();
  });

  it('price to quote is saved; the latest production becomes the recipe per 1 unit', async () => {
    const { db, app, cab, mb, pc } = setup();
    const j = (await request(app).post('/api/manufacturing/journals').send({
      product_id: pc, qty: 2, quote_price: 500, components: [{ product_id: cab, qty: 2, rate: 100 }, { product_id: mb, qty: 1, rate: 40 }],
    }).expect(201)).body;
    expect(j).toMatchObject({ quote_price: 500, components_cost: 240, rate: 120 });
    expect(j.quote_total).toBe(1000);
    const tot = (await request(app).post('/api/manufacturing/journals').send({ product_id: pc, qty: 9, quote_total: 200, components: [{ product_id: mb, qty: 0.5, rate: 40 }] }).expect(201)).body;
    expect(tot).toMatchObject({ quote_total: 200, quote_price: 22.22 });
    const opt = (await request(app).get('/api/manufacturing/options').expect(200)).body;
    expect(opt.recipes[String(pc)].lines).toEqual([{ product_id: mb, qty_per_unit: 0.055556 }]);
    await request(app).post('/api/manufacturing/journals').send({ product_id: pc, qty: 1, quote_price: -1, components: [{ product_id: cab, qty: 1, rate: 100 }] }).expect(400);
    db.close();
  });

  it('raw materials list is added once, grouped', () => {
    const db = createDatabase(':memory:');
    expect(seedRawMaterialList(db)).toBe(RAW_MATERIAL_COUNT);
    expect(seedRawMaterialList(db)).toBe(0);
    const p = db.prepare(`SELECT category, unit, material_group, notes FROM products WHERE name = 'Iron ore'`).get() as any;
    expect(p).toMatchObject({ category: 'RAW_MATERIAL', unit: 'KG', material_group: 'Mined & Earth-Based › Metals & Ores', notes: 'Hematite, magnetite' });
    db.close();
  });

  it('bill: overall discount before GST, GST per raw material at its own rate', async () => {
    const { db, app, cab, mb, pc } = setup();
    // 2 × 100 = 200 @18%, 1 × 40 = 40 @5%; discount 10% = 24 → 20 + 4
    const j = (await request(app).post('/api/manufacturing/journals').send({
      product_id: pc, qty: 2, quote_total: 400, discount_type: 'PCT', discount_value: 10,
      components: [{ product_id: cab, qty: 2, rate: 100, gst_rate: 18 }, { product_id: mb, qty: 1, rate: 40, gst_rate: 5 }],
    }).expect(201)).body;
    expect(j).toMatchObject({ components_cost: 240, discount_amount: 24, taxable_value: 216, cgst: 17.1, sgst: 17.1, gst_amount: 34.2, total_amount: 250.2, rate: 108 });
    expect(j.components.map((c: any) => [c.gst_rate, c.discount, c.taxable, c.gst_amount])).toEqual([[18, 20, 180, 32.4], [5, 4, 36, 1.8]]);
    // no GST rate sent → the product's own rate (18%)
    const k = (await request(app).post('/api/manufacturing/journals').send({ product_id: pc, qty: 1, discount_type: 'AMT', discount_value: 10, components: [{ product_id: cab, qty: 1, rate: 100 }] }).expect(201)).body;
    expect(k).toMatchObject({ discount_amount: 10, taxable_value: 90, gst_amount: 16.2, total_amount: 106.2 });
    await request(app).post('/api/manufacturing/journals').send({ product_id: pc, qty: 1, discount_value: 500, components: [{ product_id: mb, qty: 1, rate: 40 }] }).expect(400);
    await request(app).post('/api/manufacturing/journals').send({ product_id: pc, qty: 1, components: [{ product_id: mb, qty: 1, rate: 40, gst_rate: 7 }] }).expect(400);
    db.close();
  });

  it('discount paise go to the last line so the lines add up exactly', () => {
    const b = calcMfgBill([{ amount: 33.33, gst_rate: 18 }, { amount: 33.33, gst_rate: 5 }, { amount: 33.34, gst_rate: 0 }], { type: 'AMT', value: 10 });
    expect(b.lines.reduce((s, l) => s + l.discount, 0)).toBeCloseTo(10, 10);
    expect(b.taxable_value).toBe(90);
    expect(b.slabs.map((x) => x.rate)).toEqual([0, 5, 18]);
  });

  it('item discount % per raw material comes off before the overall discount and GST', async () => {
    const { db, app, cab, mb, pc } = setup();
    // 2 × 100 = 200 less 10% = 180 @18%; 1 × 40 = 40 @5%; overall ₹22 → 18 + 4
    const j = (await request(app).post('/api/manufacturing/journals').send({
      product_id: pc, qty: 2, discount_type: 'AMT', discount_value: 22,
      components: [{ product_id: cab, qty: 2, rate: 100, disc_pct: 10, gst_rate: 18 }, { product_id: mb, qty: 1, rate: 40, gst_rate: 5 }],
    }).expect(201)).body;
    expect(j).toMatchObject({ components_cost: 240, line_discount: 20, discount_amount: 22, taxable_value: 198, gst_amount: 30.96, total_amount: 228.96, rate: 99 });
    expect(j.components.map((c: any) => [c.disc_pct, c.line_discount, c.discount, c.taxable])).toEqual([[10, 20, 18, 162], [0, 0, 4, 36]]);
    await request(app).post('/api/manufacturing/journals').send({ product_id: pc, qty: 1, components: [{ product_id: mb, qty: 1, rate: 40, disc_pct: 120 }] }).expect(400);
    db.close();
  });
});
