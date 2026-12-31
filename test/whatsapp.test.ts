import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { phoneFromJid, setWhatsAppFolder } from '../src/server/whatsapp.js';
import { tabForRequest } from '../src/shared/access.js';

// Never touch the real data/whatsapp folder from tests (and no WhatsApp connection is opened here)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-wa-'));
setWhatsAppFolder(tmp);
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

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

describe('WhatsApp settings – each person links their own WhatsApp', () => {
  it('WhatsApp settings is a tab that can be ticked on a login, and guards /api/whatsapp', () => {
    expect(tabForRequest('GET', '/api/whatsapp/status')).toBe('whatsapp');
    expect(tabForRequest('POST', '/api/whatsapp/connect')).toBe('whatsapp');
  });

  it('an employee needs the WhatsApp settings tab; Owner sees their own link', async () => {
    const { db, app, O, add, login } = await setup();
    await add({ name: 'Ravi Kumar', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['sales'] }).expect(201);
    await add({ name: 'Anand', username: 'anand', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['stage1', 'whatsapp'] }).expect(201);

    const ravi = await login('ravi', 'secret1');
    const no = await request(app).get('/api/whatsapp/status').set({ 'X-User-Token': ravi.token }).expect(403);
    expect(no.body.error.code).toBe('NO_ACCESS');
    await request(app).post('/api/whatsapp/connect').set({ 'X-User-Token': ravi.token }).send({}).expect(403);

    const anand = await login('anand', 'secret1');
    expect(anand.user?.tabs ?? (await request(app).get('/api/auth/status').set({ 'X-User-Token': anand.token })).body.user.tabs).toContain('whatsapp');
    const st = (await request(app).get('/api/whatsapp/status').set({ 'X-User-Token': anand.token }).expect(200)).body;
    expect(st).toMatchObject({ state: 'disconnected', qr: null, number: null, who: 'Anand' });

    const own = (await request(app).get('/api/whatsapp/status').set(O).expect(200)).body;
    expect(own).toMatchObject({ state: 'disconnected', who: 'Meena Owner' });

    // not signed in at all
    await request(app).get('/api/whatsapp/status').expect(401);
    // disconnecting when nothing is linked is harmless
    await request(app).post('/api/whatsapp/logout').set({ 'X-User-Token': anand.token }).send({}).expect(200);
    db.close();
  });

  it('shows the phone number nicely', () => {
    expect(phoneFromJid('919876543210:12@s.whatsapp.net')).toBe('+91 98765 43210');
    expect(phoneFromJid('14155550100@s.whatsapp.net')).toBe('+14155550100');
    expect(phoneFromJid(undefined)).toBeNull();
  });
});
