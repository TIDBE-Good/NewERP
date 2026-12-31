import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { adjustStock } from '../src/server/workflow.js';

const as = (role: string, name: string, token?: string) => ({
  'X-User-Role': role, 'X-User-Name': encodeURIComponent(name), ...(token ? { 'X-Admin-Token': token } : {}),
});

describe('Owner / Admin notifications of employee actions', () => {
  it('an employee deleting a bill pops up for both Owner and Admin; each acknowledges on their own', async () => {
    const db = createDatabase(':memory:');
    const ins = db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code, gst_rate) VALUES (?, ?, ?, ?, '3923', 18)`);
    const raw = Number(ins.run('PP01', 'Polypropylene', 'RAW_MATERIAL', 'KG').lastInsertRowid);
    const box = Number(ins.run('SB01', 'Soap box', 'FINISHED_GOOD', 'PCS').lastInsertRowid);
    adjustStock(db, { productId: raw, store: 'RAW_MATERIAL_STORE', delta: 50, movementType: 'TEST_OPENING', refType: 'test', refId: 0, refNumber: 'TEST' });
    const app = createApp(db);
    const owner = (await request(app).post('/api/owner/setup').send({ pin: '2468', name: 'Gokul' }).expect(201)).body.token;
    const admin = (await request(app).post('/api/admin/setup').send({ pin: '1357', name: 'Asha' }).expect(201)).body.token;
    const O = as('OWNER', 'Gokul', owner); const A = as('ADMIN', 'Asha', admin);

    // employee makes and deletes a bill
    const pm = as('PURCHASE_MANAGER', 'Shanmugam');
    const j = (await request(app).post('/api/manufacturing/journals').set(pm).send({ product_id: box, qty: 5, quote_total: 100, components: [{ product_id: raw, qty: 10, rate: 5 }] }).expect(201)).body;
    await request(app).delete(`/api/manufacturing/journals/${j.id}`).set(pm).expect(200);
    // the Owner's own action is not an employee action
    await request(app).post('/api/manufacturing/journals').set(O).send({ product_id: box, qty: 1, quote_total: 10, components: [{ product_id: raw, qty: 1, rate: 5 }] }).expect(201);

    for (const h of [O, A]) {
      const n = (await request(app).get('/api/notifications').set(h).expect(200)).body;
      expect(n.items.map((i: any) => i.action)).toEqual(['DELETE_MFG_JOURNAL', 'CREATE_MFG_JOURNAL']);
      expect(n.items[0]).toMatchObject({ alert: true, done_by: 'Shanmugam', done_role: 'PURCHASE_MANAGER', unread: true });
      expect(n.items[0].summary).toMatch(new RegExp(`${j.number} deleted`));
      expect([n.unread, n.alerts.length]).toEqual([2, 1]);
    }
    // Owner acknowledges the popup and reads all – the Admin still has them
    await request(app).post('/api/notifications/ack').set(O).send({}).expect(200);
    const o2 = (await request(app).post('/api/notifications/read').set(O).send({}).expect(200)).body;
    expect([o2.unread, o2.alerts.length]).toEqual([0, 0]);
    const a2 = (await request(app).get('/api/notifications').set(A).expect(200)).body;
    expect([a2.unread, a2.alerts.length]).toEqual([2, 1]);

    // employees cannot read them
    await request(app).get('/api/notifications').set(pm).expect(403);
    db.close();
  });
});
