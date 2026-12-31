import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';

async function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  const app = createApp(db);
  const owner = (await request(app).post('/api/owner/setup').send({ pin: '4321', name: 'Meena Owner' }).expect(201)).body.token as string;
  const O = { 'X-User-Role': 'OWNER', 'X-User-Name': 'Meena Owner', 'X-Admin-Token': owner };
  const add = (body: any) => request(app).post('/api/users').set(O).send(body);
  const login = async (username: string, password: string) => (await request(app).post('/api/auth/login').send({ username, password }).expect(200)).body;
  return { db, app, O, add, login };
}
const CUSTOMER = { name: 'Sai Motors', state_code: '27', phone: '9822011111', address: 'Nashik' };

describe('Staff logins – Owner / Admin give employees a login with tabs', () => {
  it('only the Owner / Admin can manage logins, and the details are checked', async () => {
    const { db, app, add } = await setup();
    await request(app).post('/api/users').send({ name: 'Ravi', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['stage1'] }).expect(403);
    await request(app).get('/api/users').expect(403);
    await add({ name: 'Ravi', username: 'ra', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['stage1'] }).expect(400);
    await add({ name: 'Ravi', username: 'ravi k', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['stage1'] }).expect(400);
    await add({ name: 'Ravi', username: 'ravi', password: '123', role: 'PURCHASE_MANAGER', tabs: ['stage1'] }).expect(400);
    await add({ name: 'Ravi', username: 'ravi', password: 'secret1', role: 'OWNER', tabs: ['stage1'] }).expect(400);
    await add({ name: 'Ravi', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: [] }).expect(400);
    await add({ name: 'Ravi', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['nope'] }).expect(400);
    const u = (await add({ name: 'Ravi Kumar', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['sales', 'stage1'] }).expect(201)).body;
    expect(u).toMatchObject({ name: 'Ravi Kumar', username: 'ravi', role: 'PURCHASE_MANAGER', tabs: ['stage1', 'sales'], active: true });
    expect(u.password_hash).toBeUndefined();
    await add({ name: 'Other', username: 'RAVI', password: 'secret1', role: 'MANAGER', tabs: ['stage1'] }).expect(409);
    db.close();
  });

  it('the employee signs in; role and name come from the login; only ticked tabs work', async () => {
    const { db, app, add, login } = await setup();
    await add({ name: 'Ravi Kumar', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['sales'] }).expect(201);
    await request(app).post('/api/auth/login').send({ username: 'ravi', password: 'wrong!!' }).expect(401);
    await request(app).post('/api/auth/login').send({ username: 'nobody', password: 'secret1' }).expect(401);
    const r = await login('Ravi', 'secret1'); // username is not case-sensitive
    const U = { 'X-User-Token': r.token, 'X-User-Role': 'OWNER', 'X-User-Name': 'Fake Boss' }; // claimed role / name are ignored
    const st = (await request(app).get('/api/auth/status').set(U).expect(200)).body;
    expect(st).toMatchObject({ logins_in_use: true, user: { username: 'ravi', tabs: ['sales'] } });

    const c = (await request(app).post('/api/customers').set(U).send(CUSTOMER).expect(201)).body;
    const log = db.prepare(`SELECT done_by, done_role FROM audit_logs WHERE entity_type = 'customer' AND entity_id = ?`).get(c.id) as any;
    expect(log).toEqual({ done_by: 'Ravi Kumar', done_role: 'PURCHASE_MANAGER' });

    const no = await request(app).post('/api/purchase-entries').set(U).send({}).expect(403);
    expect(no.body.error.code).toBe('NO_ACCESS');
    await request(app).post('/api/manufacturing/journals').set(U).send({}).expect(403);
    await request(app).get('/api/reports/ledger').query({ type: 'stock_summary' }).set(U).expect(403);
    await request(app).get('/api/users').set(U).expect(403); // employees cannot manage logins
    db.close();
  });

  it('once logins exist, nobody changes anything without signing in', async () => {
    const { db, app, O, add } = await setup();
    // before any login: works as before (name only)
    await request(app).post('/api/customers').set({ 'X-User-Role': 'PURCHASE_MANAGER', 'X-User-Name': 'Priya' }).send({ ...CUSTOMER, phone: '9822011112' }).expect(201);
    await add({ name: 'Ravi Kumar', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['sales'] }).expect(201);
    await request(app).post('/api/customers').send({ ...CUSTOMER, phone: '9822011113' }).expect(401);
    await request(app).post('/api/customers').set({ 'X-User-Role': 'PURCHASE_MANAGER', 'X-User-Name': 'Priya' }).send({ ...CUSTOMER, phone: '9822011114' }).expect(401);
    await request(app).get('/api/reports/ledger').query({ type: 'stock_summary' }).expect(401);
    await request(app).get('/api/customers').expect(200); // reading lists stays open
    await request(app).post('/api/customers').set(O).send({ ...CUSTOMER, phone: '9822011115' }).expect(201); // Owner with PIN
    db.close();
  });

  it('changing tabs applies at once; turning off, new password and delete sign the employee out', async () => {
    const { db, app, O, add, login } = await setup();
    const u = (await add({ name: 'Ravi Kumar', username: 'ravi', password: 'secret1', role: 'MANAGER', tabs: ['sales'] }).expect(201)).body;
    let t = (await login('ravi', 'secret1')).token;
    await request(app).get('/api/reports/ledger').query({ type: 'stock_summary' }).set({ 'X-User-Token': t }).expect(403);
    await request(app).put(`/api/users/${u.id}`).set(O).send({ tabs: ['sales', 'reports'] }).expect(200);
    await request(app).get('/api/reports/ledger').query({ type: 'stock_summary' }).set({ 'X-User-Token': t }).expect(200);
    // download links carry the sign-in in the address
    await request(app).get('/api/reports/ledger.csv').query({ type: 'stock_summary', ut: t }).expect(200);

    await request(app).put(`/api/users/${u.id}`).set(O).send({ active: false }).expect(200);
    expect((await request(app).get('/api/auth/status').set({ 'X-User-Token': t }).expect(200)).body.user).toBeNull();
    expect((await request(app).post('/api/auth/login').send({ username: 'ravi', password: 'secret1' }).expect(403)).body.error.code).toBe('LOGIN_OFF');
    await request(app).put(`/api/users/${u.id}`).set(O).send({ active: true, password: 'newpass9' }).expect(200);
    await request(app).post('/api/auth/login').send({ username: 'ravi', password: 'secret1' }).expect(401);
    t = (await login('ravi', 'newpass9')).token;
    await request(app).post('/api/auth/logout').set({ 'X-User-Token': t }).expect(200);
    expect((await request(app).get('/api/auth/status').set({ 'X-User-Token': t }).expect(200)).body.user).toBeNull();

    t = (await login('ravi', 'newpass9')).token;
    expect((await request(app).delete(`/api/users/${u.id}`).set(O).expect(200)).body.deleted).toBe('ravi');
    expect((await request(app).get('/api/auth/status').set({ 'X-User-Token': t }).expect(200)).body.user).toBeNull();
    expect((await request(app).get('/api/users').set(O).expect(200)).body).toHaveLength(0);
    const acts = (db.prepare(`SELECT action FROM audit_logs WHERE entity_type = 'app_user' ORDER BY id`).all() as any[]).map((a) => a.action);
    expect(acts).toEqual(['CREATE_USER', 'UPDATE_USER', 'UPDATE_USER', 'UPDATE_USER', 'DELETE_USER']);
    db.close();
  });

  it('allows creating and signing in as an ADMIN user, and migrates legacy app_users tables', async () => {
    const { db, app, O, add, login } = await setup();

    const created = (await add({
      name: 'GOKUL', username: 'gokul', password: 'secret1', role: 'ADMIN', tabs: ['stage1', 'stage2', 'stage3', 'stage4', 'sales', 'reports', 'whatsapp'],
    }).expect(201)).body;
    expect(created.role).toBe('ADMIN');

    const logged = await login('gokul', 'secret1');
    expect(logged.user.role).toBe('ADMIN');
    expect(logged.user.name).toBe('GOKUL');

    // Simulate legacy table without ADMIN in CHECK and verify migrateUsers upgrades it
    const { migrateUsers } = await import('../src/server/users.js');
    db.exec(`PRAGMA foreign_keys = OFF; DROP TABLE app_users; CREATE TABLE app_users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL CHECK (role IN ('PURCHASE_MANAGER','MANAGER')), password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, tabs TEXT NOT NULL DEFAULT '[]', active INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT, last_login_at TEXT); PRAGMA foreign_keys = ON;`);
    migrateUsers(db);
    await add({
      name: 'ADMIN TWO', username: 'admin2', password: 'secret1', role: 'ADMIN', tabs: ['stage1'],
    }).expect(201);
  });

  it('locks a login after 5 wrong passwords', async () => {
    const { db, app, add } = await setup();
    await add({ name: 'Lock Test', username: 'locktest', password: 'secret1', role: 'MANAGER', tabs: ['sales'] }).expect(201);
    for (let i = 0; i < 4; i++) await request(app).post('/api/auth/login').send({ username: 'locktest', password: 'bad-pass' }).expect(401);
    await request(app).post('/api/auth/login').send({ username: 'locktest', password: 'bad-pass' }).expect(429);
    await request(app).post('/api/auth/login').send({ username: 'locktest', password: 'secret1' }).expect(429);
    db.close();
  });
});
