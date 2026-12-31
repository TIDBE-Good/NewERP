import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';

const PM = { 'X-User-Role': 'PURCHASE_MANAGER', 'X-User-Name': 'Priya' };

function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  return { db, app: createApp(db) };
}
const today = (db: any) => (db.prepare(`SELECT date('now', 'localtime') AS d`).get() as any).d as string;

describe('Daily work report', () => {
  it('lists every activity of the day by section, with who did it and amounts', async () => {
    const { db, app } = setup();
    const d = today(db);
    const before = (await request(app).get(`/api/reports/daily?date=${d}`).expect(200)).body.total;

    // Do some work as Priya
    const qt = await request(app).post('/api/quotations').set(PM).send({ vendor_id: 1, credit_days: 30, lines: [{ product_id: 1, qty: 10, unit_rate: 100 }] }).expect(201);
    await request(app).post(`/api/quotations/${qt.body.id}/approve`).set(PM).send({}).expect(200);
    await request(app).post('/api/purchase-entries').set(PM).send({
      invoice_no: 'R-1', invoice_date: d, vendor_id: 1, payment_mode: 'CASH', godown: 'MAIN_GODOWN',
      lines: [{ product_id: 1, qty: 1, rate: 1000, gst_rate: 18 }],
    }).expect(201);
    await request(app).post('/api/products').set(PM).send({ sku: 'rm-999', name: 'Test Rod', category: 'RAW_MATERIAL', hsn_code: '7214' }).expect(201);

    const rep = (await request(app).get(`/api/reports/daily?date=${d}`).expect(200)).body;
    expect(rep.total).toBe(before + 4);
    const mine = rep.rows.slice(-4);
    expect(mine.map((r: any) => r.action)).toEqual(['Quotation created', 'Quotation approved', 'Purchase bill entered', 'Product added']);
    expect(mine.map((r: any) => r.section)).toEqual(['Quotations', 'Quotations', 'Purchase entry', 'Masters']);
    expect(mine.every((r: any) => r.done_by === 'Priya')).toBe(true);
    expect(mine[0]).toMatchObject({ reference: qt.body.number, amount: 1180 }); // 10 × 100 + 18 % GST
    expect(mine[1].amount).toBeNull(); // approval does not count the money twice
    expect(mine[2]).toMatchObject({ amount: 1180 });
    expect(mine[2].reference).toMatch(/^PE\/.*\(bill R-1\)$/);
    expect(mine[3].reference).toBe('RM-999 – Test Rod');
    expect(rep.people).toContain('Priya');
    expect(rep.sections.find((s: any) => s.section === 'Purchase entry')).toMatchObject({ count: 1, amount: 1180 });
    expect(rep.rows[0].time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(rep.last_id).toBeGreaterThan(0);

    // Other days are not mixed in
    expect((await request(app).get('/api/reports/daily?date=2001-01-01').expect(200)).body.total).toBe(0);
    await request(app).get('/api/reports/daily?date=yesterday').expect(400);
    expect((await request(app).get('/api/reports/days').expect(200)).body[0]).toMatchObject({ date: d });
    db.close();
  });

  it('downloads an Excel-ready CSV of the day', async () => {
    const { db, app } = setup();
    const d = today(db);
    await request(app).post('/api/products').set({ ...PM, 'X-User-Name': 'Ravi' })
      .send({ sku: 'SP-9', name: '=HYPERLINK("x"), "quoted"', category: 'SPARE_PART', hsn_code: '8482' }).expect(201);
    const r = await request(app).get(`/api/reports/daily.csv?date=${d}`).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toBe(`attachment; filename="ERP-daily-report-${d}.csv"`);
    const text = r.text;
    expect(text.charCodeAt(0)).toBe(0xfeff); // BOM so Excel shows ₹ correctly
    expect(text).toContain('S.No,Time,Section,Action,Reference,Details,Amount (₹),Done by');
    expect(text).toContain('Masters,Product added');
    expect(text).toContain(',Ravi');
    // Quotes inside text are escaped
    expect(text).toContain('"SP-9 – =HYPERLINK(""x""), ""quoted"""');
    // A cell that starts with "=" is neutralised so Excel does not run it as a formula
    await request(app).post('/api/products').set({ ...PM, 'X-User-Name': '=cmd|calc' })
      .send({ sku: 'SP-10', name: 'Washer', category: 'SPARE_PART', hsn_code: '7318' }).expect(201);
    const t2 = (await request(app).get(`/api/reports/daily.csv?date=${d}`).expect(200)).text;
    expect(t2).toContain(",'=cmd|calc");
    expect(t2).not.toMatch(/(^|,)=/m);
    db.close();
  });
});
