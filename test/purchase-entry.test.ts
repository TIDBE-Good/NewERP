import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';

function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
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

const base = {
  invoice_no: '55',
  invoice_date: '2026-12-01',
  date: '2026-12-02',
  vendor_id: 1, // Bharat Steel – same state (27) → CGST + SGST
  payment_mode: 'CREDIT',
  godown: 'MAIN_GODOWN',
  reverse_charge: true,
  lines: [{ product_id: 1, qty: 1, mrp: 150000, rate: 100000, disc_pct: 0, gst_rate: 12 }],
};

describe('Purchase entry (supplier bill)', () => {
  it('calculates taxable, CGST/SGST, invoice value and net payable like the bill', async () => {
    const { db, app } = setup();
    const r = await request(app).post('/api/purchase-entries').set({ 'X-User-Role': 'PURCHASE_MANAGER', 'X-User-Name': 'Priya' }).send(base).expect(201);
    expect(r.body).toMatchObject({
      invoice_type: 'INTRA_STATE', reverse_charge: true, payment_mode: 'CREDIT', godown: 'MAIN_GODOWN',
      taxable_amount: 100000, cgst: 6000, sgst: 6000, igst: 0, invoice_value: 112000, net_payable: 112000, round_off: 0, created_by: 'Priya',
    });
    expect(r.body.number).toMatch(/^PE\//);
    expect(r.body.lines[0]).toMatchObject({ item_code: 'CR01', unit: 'KG', qty: 1, mrp: 150000, rate: 100000, taxable: 100000 });

    // A/c balance counts credit purchases
    expect((await request(app).get('/api/vendors/1/balance').expect(200)).body.balance).toBe(112000);
    expect((await request(app).get('/api/purchase-entries').expect(200)).body).toHaveLength(1);

    // Same supplier invoice number cannot be entered twice
    const dup = await request(app).post('/api/purchase-entries').send(base).expect(409);
    expect(dup.body.error.message).toMatch(/already entered/);
    db.close();
  });

  it('uses IGST for another state, applies discounts, freight, cess, round-off and TCS', async () => {
    const { db, app } = setup();
    const r = await request(app).post('/api/purchase-entries').send({
      ...base, vendor_id: 2, invoice_no: 'KA-9', payment_mode: 'UPI', reverse_charge: false,
      cess: 10, discount: 100, freight: 250.4, tcs: 5,
      lines: [
        { product_id: 3, qty: 10, rate: 240, disc_pct: 10 }, // 2400 − 240 = 2160, GST 18%
        { product_id: 4, qty: 2, rate: 450, disc_amt: 50 }, //  900 − 50 = 850
      ],
    }).expect(201);
    // taxable 3010, IGST 541.80, + cess 10 + freight 250.40 − disc 100 = 3712.20 → 3712, round-off −0.20
    expect(r.body).toMatchObject({
      invoice_type: 'INTER_STATE', taxable_amount: 3010, cgst: 0, sgst: 0, igst: 541.8,
      invoice_value: 3712, round_off: -0.2, tcs: 5, net_payable: 3717,
    });
    expect(r.body.lines.map((l: any) => l.disc_amt)).toEqual([240, 50]);
    expect((await request(app).get('/api/vendors/2/balance').expect(200)).body.balance).toBe(0); // paid by UPI, not credit
    db.close();
  });

  it('rejects bad input', async () => {
    const { db, app } = setup();
    await request(app).post('/api/purchase-entries').send({ ...base, invoice_no: '' }).expect(400);
    await request(app).post('/api/purchase-entries').send({ ...base, lines: [] }).expect(400);
    await request(app).post('/api/purchase-entries').send({ ...base, payment_mode: 'CHEQUE' }).expect(400);
    await request(app).post('/api/purchase-entries').send({ ...base, lines: [{ ...base.lines[0], qty: 0 }] }).expect(400);
    await request(app).post('/api/purchase-entries').send({ ...base, lines: [{ ...base.lines[0], disc_pct: 120 }] }).expect(400);
    const late = await request(app).post('/api/purchase-entries').send({ ...base, invoice_date: '2026-12-05' }).expect(400);
    expect(late.body.error.message).toMatch(/after the purchase date/);
    const big = await request(app).post('/api/purchase-entries').send({ ...base, lines: [{ ...base.lines[0], disc_amt: 200000 }] }).expect(400);
    expect(big.body.error.message).toMatch(/discount is more/);
    // PO must belong to the same supplier (PO 2 is for vendor 3)
    const poRes = await request(app).get('/api/purchase-orders').expect(200);
    const otherPo = poRes.body.find((p: any) => p.vendor_id !== 1);
    if (otherPo) await request(app).post('/api/purchase-entries').send({ ...base, po_id: otherPo.id }).expect(400);
    // Vendor waiting for approval cannot be used
    const pending = db.prepare(`SELECT id FROM vendors WHERE status <> 'ACTIVE'`).get() as any;
    if (pending) {
      const r = await request(app).post('/api/purchase-entries').send({ ...base, vendor_id: pending.id }).expect(422);
      expect(r.body.error.message).toMatch(/not active/);
    }
    db.close();
  });
});

describe('Purchase entry without godown or PO', () => {
  it('saves when the screen sends no godown and no PO (defaults to Main Godown)', async () => {
    const { db, app } = setup();
    const { godown, ...noGodown } = base;
    const r = await request(app).post('/api/purchase-entries').send({ ...noGodown, invoice_no: 'NG-1' }).expect(201);
    expect(r.body.godown).toBe('MAIN_GODOWN');
    expect(r.body.po_id ?? null).toBeNull();
    db.close();
  });
});

describe('Purchase entry – new product with an item code', () => {
  it('creates a typed-in product, keeping a free code or giving a random one', async () => {
    const { db, app } = setup();
    const { godown, ...b } = base;
    const r = await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'NP-1', lines: [
      { new_product: { name: 'Brass Nozzle 6mm', sku: 'BN01', unit: 'pcs' }, qty: 10, rate: 50, gst_rate: 18 },
      { new_product: { name: 'Rubber Gasket', sku: 'CR01' }, qty: 5, rate: 20 }, // CR01 already used → RG01 from the name
    ] }).expect(201);
    expect(r.body.lines).toHaveLength(2);
    const prods = (await request(app).get('/api/products').expect(200)).body;
    const nozzle = prods.find((p: any) => p.name === 'Brass Nozzle 6mm');
    expect(nozzle.sku).toBe('BN01');
    expect(nozzle.unit).toBe('PCS');
    const gasket = prods.find((p: any) => p.name === 'Rubber Gasket');
    expect(gasket.sku).toBe('RG01');
    // Same letters again -> next number
    await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'NP-0', lines: [{ new_product: { name: 'Round Gear' }, qty: 1, rate: 5 }] }).expect(201);
    expect((await request(app).get('/api/products').expect(200)).body.find((p: any) => p.name === 'Round Gear').sku).toBe('RG02');
    // Typing the same name again uses the existing product, no duplicate
    await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'NP-2', lines: [{ new_product: { name: 'brass nozzle 6mm', sku: 'BN02' }, qty: 1, rate: 50 }] }).expect(201);
    expect((await request(app).get('/api/products').expect(200)).body.filter((p: any) => /nozzle/i.test(p.name))).toHaveLength(1);
    // A row with neither a product nor a name is refused
    await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'NP-3', lines: [{ qty: 1, rate: 5 }] }).expect(400);
    db.close();
  });
});

describe('Old product codes are changed once', () => {
  it('turns RM-101 style codes into CR01 style, only once', async () => {
    const { createDatabase } = await import('../src/server/db.js');
    const { recodeProductsOnce } = await import('../src/server/purchaseEntries.js');
    const db = createDatabase(':memory:');
    db.exec(`DELETE FROM app_meta`);
    db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code) VALUES ('RM-101', 'Cold Rolled Steel Sheet (2mm)', 'RAW_MATERIAL', 'KG', '7209'), ('SP-201', 'SKF 6205 Ball Bearing', 'SPARE_PART', 'PCS', '8482')`).run();
    recodeProductsOnce(db);
    const codes = (db.prepare(`SELECT sku FROM products ORDER BY id`).all() as any[]).map((r) => r.sku);
    expect(codes).toEqual(['CR01', 'SB01']);
    // Runs only once: a code typed later in the old style is left alone
    db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code) VALUES ('X-1', 'Test', 'RAW_MATERIAL', 'PCS', '')`).run();
    recodeProductsOnce(db);
    expect((db.prepare(`SELECT sku FROM products WHERE name = 'Test'`).get() as any).sku).toBe('X-1');
    db.close();
  });
});

describe('Purchase entry without reverse charge or payment mode', () => {
  it('saves as credit, no reverse charge, when the screen sends neither', async () => {
    const { db, app } = setup();
    const { godown, payment_mode, reverse_charge, ...b } = base;
    const r = await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'NPM-1' }).expect(201);
    expect(r.body.payment_mode).toBe('CREDIT');
    expect(r.body.reverse_charge).toBe(false);
    db.close();
  });
});

describe('Invoice type – Cash / Credit / Transfer / Multiple', () => {
  it('is saved on the quotation and on the purchase entry', async () => {
    const { db, app } = setup();
    const q = await request(app).post('/api/quotations').send({ vendor_id: 1, invoice_type: 'MULTIPLE', lines: [{ product_id: 1, qty: 2 }] }).expect(201);
    expect(q.body.invoice_type).toBe('MULTIPLE');
    expect(q.body.credit_days).toBeNull(); // credit period only for Credit
    // Credit needs a credit period in days
    await request(app).post('/api/quotations').send({ vendor_id: 1, lines: [{ product_id: 1, qty: 2 }] }).expect(400);
    await request(app).post('/api/quotations').send({ vendor_id: 1, credit_days: 0, lines: [{ product_id: 1, qty: 2 }] }).expect(400);
    const q2 = await request(app).post('/api/quotations').send({ vendor_id: 1, credit_days: 45, lines: [{ product_id: 1, unit_rate: 120 }] }).expect(201);
    expect(q2.body.credit_days).toBe(45);
    expect(q2.body.lines[0].qty).toBe(1); // P/O Rate only → quantity 1
    expect(q2.body.lines[0].unit_rate).toBe(120);
    expect(q2.body.invoice_type).toBe('CREDIT');
    await request(app).post('/api/quotations').send({ vendor_id: 1, invoice_type: 'BARTER', lines: [{ product_id: 1, qty: 2 }] }).expect(400);
    const { godown, ...b } = base;
    for (const [i, mode] of ['CASH', 'BANK_TRANSFER', 'MULTIPLE'].entries()) {
      const r = await request(app).post('/api/purchase-entries').send({ ...b, payment_mode: mode, invoice_no: `IT-${i}` }).expect(201);
      expect(r.body.payment_mode).toBe(mode);
    }
    db.close();
  });

  it('upgrades an old database so MULTIPLE is allowed, keeping old entries', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { createDatabase, seedDemoData } = await import('../src/server/db.js');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'erp-')), 'old.db');
    const db1 = createDatabase(file);
    seedDemoData(db1);
    // make it look like an old database: rebuild with the old CHECK
    const sql = (db1.prepare(`SELECT sql FROM sqlite_master WHERE name='purchase_entries'`).get() as any).sql.replace(",'MULTIPLE')", ')');
    db1.exec('PRAGMA foreign_keys = OFF; DROP TABLE purchase_entries;'); db1.exec(sql);
    db1.prepare(`INSERT INTO purchase_entries (number, date, invoice_no, invoice_date, vendor_id, invoice_type, payment_mode, godown, taxable_amount, invoice_value, net_payable) VALUES ('PE/1','2026-12-01','X','2026-12-01',1,'INTRA_STATE','CREDIT','MAIN_GODOWN',100,118,118)`).run();
    db1.close();
    const old = new DatabaseSync(file);
    expect((old.prepare(`SELECT sql FROM sqlite_master WHERE name='purchase_entries'`).get() as any).sql).not.toContain('MULTIPLE');
    old.close();
    const db2 = createDatabase(file);
    expect((db2.prepare(`SELECT sql FROM sqlite_master WHERE name='purchase_entries'`).get() as any).sql).toContain("'MULTIPLE'");
    expect((db2.prepare(`SELECT COUNT(*) AS n FROM purchase_entries`).get() as any).n).toBe(1);
    expect((db2.prepare(`PRAGMA foreign_key_check`).all() as any[]).length).toBe(0);
    db2.close();
  });
});

describe('New product (F3 in purchase entry)', () => {
  it('adds a product with an automatic SS01-style code and checks duplicates', async () => {
    const { db, app } = setup();
    const p = await request(app).post('/api/products').send({ name: 'Stainless Steel Pipe', category: 'RAW_MATERIAL', unit: 'kg', gst_rate: 18, standard_cost: 300 }).expect(201);
    expect(p.body.sku).toBe('SS01');
    expect(p.body.unit).toBe('KG');
    const p2 = await request(app).post('/api/products').send({ name: 'Steel Spring', category: 'SPARE_PART' }).expect(201);
    expect(p2.body.sku).toBe('SS02');
    await request(app).post('/api/products').send({ name: 'stainless steel pipe', category: 'RAW_MATERIAL' }).expect(409);
    await request(app).post('/api/products').send({ name: 'Other', sku: 'ss01', category: 'RAW_MATERIAL' }).expect(409);
    await request(app).post('/api/products').send({ name: 'Other', hsn_code: '12', category: 'RAW_MATERIAL' }).expect(400);
    const own = await request(app).post('/api/products').send({ name: 'Other', sku: 'ot-7', hsn_code: '7304', category: 'RAW_MATERIAL' }).expect(201);
    expect(own.body.sku).toBe('OT-7');
    db.close();
  });
});

describe('Bill amount must match the total', () => {
  it('saves only when the bill amount equals the net payable', async () => {
    const { db, app } = setup();
    const { godown, ...b } = base;
    const one = { ...b, reverse_charge: false, lines: [{ product_id: 1, qty: 2, rate: 100, gst_rate: 18 }] }; // 200 + 36 GST = 236
    const bad = await request(app).post('/api/purchase-entries').send({ ...one, invoice_no: 'BA-1', bill_amount: 230 }).expect(400);
    expect(bad.body.error.message).toMatch(/does not match/);
    expect((await request(app).get('/api/purchase-entries').expect(200)).body).toHaveLength(0);
    const ok = await request(app).post('/api/purchase-entries').send({ ...one, invoice_no: 'BA-1', bill_amount: 236 }).expect(201);
    expect(ok.body.net_payable).toBe(236);
    expect(ok.body.bill_amount).toBe(236);
    db.close();
  });
});

describe('Edit a saved purchase entry', () => {
  it('changes the bill, keeps the PE number and checks like a new one', async () => {
    const { db, app } = setup();
    const { godown, ...b } = base;
    const one = { ...b, reverse_charge: false, lines: [{ product_id: 1, qty: 2, rate: 100, gst_rate: 18 }] };
    const e1 = (await request(app).post('/api/purchase-entries').send({ ...one, invoice_no: 'E-1', bill_amount: 236 }).expect(201)).body;
    const e2 = (await request(app).post('/api/purchase-entries').send({ ...one, invoice_no: 'E-2' }).expect(201)).body;
    // change qty 2 → 3 and invoice type → cash: 300 + 54 = 354
    const up = await request(app).put(`/api/purchase-entries/${e1.id}`).send({ ...one, invoice_no: 'E-1', payment_mode: 'CASH', bill_amount: 354, lines: [{ product_id: 1, qty: 3, rate: 100, gst_rate: 18 }] }).expect(200);
    expect(up.body.number).toBe(e1.number);
    expect(up.body.net_payable).toBe(354);
    expect(up.body.payment_mode).toBe('CASH');
    expect(up.body.lines).toHaveLength(1);
    expect(up.body.lines[0].qty).toBe(3);
    // Same invoice no. as another entry of this supplier → refused; wrong bill amount → refused
    await request(app).put(`/api/purchase-entries/${e1.id}`).send({ ...one, invoice_no: 'E-2' }).expect(409);
    await request(app).put(`/api/purchase-entries/${e1.id}`).send({ ...one, invoice_no: 'E-1', bill_amount: 1 }).expect(400);
    await request(app).put(`/api/purchase-entries/9999`).send({ ...one, invoice_no: 'E-9' }).expect(404);
    expect((await request(app).get(`/api/purchase-entries/${e1.id}`).expect(200)).body.net_payable).toBe(354);
    expect((await request(app).get('/api/purchase-entries').expect(200)).body).toHaveLength(2);
    expect(e2.number).not.toBe(e1.number);
    db.close();
  });
});

describe('Purchase entry → Current stock (automatic)', () => {
  it('adds bought items to stock, corrects them on edit and shows movements', async () => {
    const { db, app } = setup();
    const { godown, ...b } = base;
    const stockOf = async (pid: number) => ((await request(app).get('/api/stock/current').expect(200)).body.find((r: any) => r.product_id === pid)?.qty ?? 0);
    const before = await stockOf(1);
    const e = (await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'ST-1', reverse_charge: false, lines: [{ product_id: 1, qty: 10, rate: 90, gst_rate: 18 }] }).expect(201)).body;
    expect(await stockOf(1)).toBe(before + 10);
    const row = (await request(app).get('/api/stock/current').expect(200)).body.find((r: any) => r.product_id === 1);
    expect(row.last_rate).toBe(90);
    expect(row.value).toBe(row.qty * 90);

    // Edit 10 → 4: stock goes down by 6
    await request(app).put(`/api/purchase-entries/${e.id}`).send({ ...b, invoice_no: 'ST-1', reverse_charge: false, lines: [{ product_id: 1, qty: 4, rate: 90, gst_rate: 18 }] }).expect(200);
    expect(await stockOf(1)).toBe(before + 4);

    const view = (await request(app).get('/api/stock/current/1').expect(200)).body;
    expect(view.qty).toBe(before + 4);
    expect(view.movements.filter((m: any) => m.ref_number === e.number).map((m: any) => m.qty_delta)).toEqual([4, -10, 10]);
    db.close();
  });

  it('refuses to edit a bill whose goods were already received into the warehouse', async () => {
    const { db, app } = setup();
    const { godown, ...b } = base;
    // product 5 is a finished good → finished goods store, which sales use
    const e = (await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'ST-2', reverse_charge: false, lines: [{ product_id: 5, qty: 3, rate: 1000, gst_rate: 18 }] }).expect(201)).body;
    await receiveAll(app, e.id);
    const r = await request(app).put(`/api/purchase-entries/${e.id}`).send({ ...b, invoice_no: 'ST-2', reverse_charge: false, lines: [{ product_id: 5, qty: 1, rate: 1000, gst_rate: 18 }] }).expect(422);
    expect(r.body.error.message).toMatch(/already checked and sent to the warehouse/);
    db.close();
  });

  it('adds stock once for purchase entries saved before the link existed', async () => {
    const { db, app } = setup();
    const { addMissingPurchaseStock } = await import('../src/server/purchaseEntries.js');
    const { godown, ...b } = base;
    const e = (await request(app).post('/api/purchase-entries').send({ ...b, invoice_no: 'ST-3', reverse_charge: false, lines: [{ product_id: 2, qty: 7, rate: 600, gst_rate: 18 }] }).expect(201)).body;
    // pretend it was saved before: remove its stock
    db.prepare(`DELETE FROM stock_ledger WHERE ref_type = 'purchase_entry' AND ref_id = ?`).run(e.id);
    db.prepare(`UPDATE stock_balances SET qty = qty - 7 WHERE product_id = 2`).run();
    addMissingPurchaseStock(db);
    addMissingPurchaseStock(db); // second run adds nothing
    expect((await request(app).get('/api/stock/current/2').expect(200)).body.movements.filter((m: any) => m.ref_id === e.id)).toHaveLength(1);
    db.close();
  });
});

describe('Purchase entry – batch no and expiry', () => {
  it('saves batch no and expiry per item, keeps them on edit, and checks the date', async () => {
    const { db, app } = setup();
    const r = await request(app).post('/api/purchase-entries').send({
      ...base, invoice_no: 'BX-1',
      lines: [{ ...base.lines[0], batch_no: ' B2612 ', expiry_date: '2027-06-30' }, { product_id: 3, qty: 2, rate: 10 }],
    }).expect(201);
    expect(r.body.lines[0]).toMatchObject({ batch_no: 'B2612', expiry_date: '2027-06-30' });
    expect(r.body.lines[1]).toMatchObject({ batch_no: null, expiry_date: null });
    const e = await request(app).put(`/api/purchase-entries/${r.body.id}`).send({
      ...base, invoice_no: 'BX-1', lines: [{ ...base.lines[0], batch_no: 'B9', expiry_date: '2028-01-31' }],
    }).expect(200);
    expect(e.body.lines[0]).toMatchObject({ batch_no: 'B9', expiry_date: '2028-01-31' });
    await request(app).post('/api/purchase-entries').send({ ...base, invoice_no: 'BX-2', lines: [{ ...base.lines[0], expiry_date: '30/06/2027' }] }).expect(400);
    // Expiry is month + year only: 2027-02 (or any day in it) is saved as the last day of that month
    const m = await request(app).post('/api/purchase-entries').send({ ...base, invoice_no: 'BX-3', lines: [{ ...base.lines[0], expiry_date: '2027-02' }, { ...base.lines[0], expiry_date: '2028-02-05' }] }).expect(201);
    expect(m.body.lines.map((l: any) => l.expiry_date)).toEqual(['2027-02-28', '2028-02-29']);
    await request(app).post('/api/purchase-entries').send({ ...base, invoice_no: 'BX-4', lines: [{ ...base.lines[0], expiry_date: '2027-13' }] }).expect(400);
    db.close();
  });
});
