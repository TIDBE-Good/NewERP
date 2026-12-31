import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { decideVendor, type Actor } from '../src/server/vendors.js';

/** Approve / reject is for the future Manager / Admin portal: call the logic directly and return an HTTP-like status. */
function decide(db: any, h: Record<string, string>, id: number, body: any): { status: number; body: any } {
  const actor: Actor = { role: h['X-User-Role'] as Actor['role'], name: h['X-User-Name'] };
  try { return { status: 200, body: decideVendor(db, actor, id, body) }; } catch (e: any) { return { status: e.status ?? 500, body: e }; }
}

const PM = { 'X-User-Role': 'PURCHASE_MANAGER', 'X-User-Name': 'Priya' };
const PM2 = { 'X-User-Role': 'PURCHASE_MANAGER', 'X-User-Name': 'Rahul' };
const MANAGER = { 'X-User-Role': 'MANAGER', 'X-User-Name': 'Suresh' };
const ADMIN = { 'X-User-Role': 'ADMIN', 'X-User-Name': 'Anita' };
const ALL = { gstin_checked: true, pan_checked: true, address_checked: true, terms_agreed: true };

const NEW_VENDOR = {
  registration_type: 'MANUAL',
  address: 'Bhosari MIDC, Pune',
  pincode: '411026',
  code: 'vend-010',
  name: 'Western Fasteners Pvt Ltd',
  gstin: '', // unregistered vendor in this test
  state_code: '27',
  contact_person: 'Mr. Patil',
  email: 'sales@westernfasteners.in',
  phone: '9822012345',
  payment_terms: 'Net 30',
  justification: 'Second source for M8 bolts',
};

function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  return { db, app: createApp(db) };
}

describe('Vendor registration → Owner / Manager approval → vendor active', () => {
  it('runs the full approval flow and only then lets the vendor be used', async () => {
    const { db, app } = setup();

    // Approve route now exists (Owner / Manager); vendor 1 is already active, so nothing to decide
    await request(app).post('/api/vendors/1/decision').set(MANAGER).send({ decision: 'APPROVE' }).expect(400);

    // Nobody chosen → asked to choose
    await request(app).post('/api/vendors').send(NEW_VENDOR).expect(401);
    // Only the Purchase Manager registers
    await request(app).post('/api/vendors').set(MANAGER).send(NEW_VENDOR).expect(403);

    const created = await request(app).post('/api/vendors').set(PM).send(NEW_VENDOR).expect(201);
    const id = created.body.vendor.id;
    expect(created.body.vendor.status).toBe('PENDING_APPROVAL');
    expect(created.body.vendor.verified).toBe(0);
    expect(created.body.request.number).toMatch(/^VAR\//);
    expect(created.body.request.requested_by).toBe('Priya');

    // Shows in the manager's inbox
    const inbox = await request(app).get('/api/vendor-approvals?status=PENDING').expect(200);
    expect(inbox.body.some((r: any) => r.vendor_id === id)).toBe(true);

    // The old "send to vendor" step is gone; a pending vendor's quotation cannot be approved
    await request(app).post(`/api/vendors/${id}/send`).set(PM).send({ channel: 'EMAIL' }).expect(404);
    const q = await request(app).post('/api/quotations').send({ vendor_id: id, credit_days: 30, lines: [{ product_id: 1, qty: 1, unit_rate: 10 }] }).expect(201);
    await request(app).post(`/api/quotations/${q.body.id}/approve`).send({}).expect(422);

    // Purchase Manager cannot approve; approval needs every check ticked
    expect(decide(db, PM2, id, { decision: 'APPROVE', checklist: ALL }).status).toBe(403);
    expect(decide(db, MANAGER, id, { decision: 'APPROVE', checklist: { gstin_checked: true } }).status).toBe(422);

    const approved = decide(db, MANAGER, id, { decision: 'APPROVE', remarks: 'OK', checklist: ALL });
    expect(approved.status).toBe(200);
    // Approval is the last step: the vendor is active straight away (vendor is told by hand)
    expect(approved.body.vendor.status).toBe('ACTIVE');
    expect(approved.body.vendor.verified).toBe(1);
    expect(approved.body.vendor.verified_by).toBe('Suresh');
    expect(approved.body.request.decided_by).toBe('Suresh');

    // Approving twice is refused
    expect(decide(db, ADMIN, id, { decision: 'APPROVE', checklist: ALL }).status).toBe(400);

    // Now the vendor's quotation can be approved
    await request(app).post(`/api/quotations/${q.body.id}/approve`).send({}).expect(200);

    // The approval form shows the whole trail
    const form = await request(app).get(`/api/vendors/${id}/approval-form`).expect(200);
    expect(form.body.trail.map((t: any) => t.action)).toEqual(['SUBMIT_VENDOR', 'APPROVE_VENDOR']);
    db.close();
  });

  it('rejects with a reason, blocks self-approval, and allows correcting & resubmitting', async () => {
    const { db, app } = setup();
    const created = await request(app).post('/api/vendors').set(PM).send({ ...NEW_VENDOR, code: 'VEND-011' }).expect(201);
    const id = created.body.vendor.id;

    // Same person (name) cannot approve their own request even as Admin
    expect(decide(db, { 'X-User-Role': 'ADMIN', 'X-User-Name': 'priya' }, id, { decision: 'APPROVE', checklist: ALL }).status).toBe(403);
    // Reject needs a reason
    expect(decide(db, ADMIN, id, { decision: 'REJECT' }).status).toBe(400);
    const rejected = decide(db, ADMIN, id, { decision: 'REJECT', remarks: 'Bank details missing' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.vendor.status).toBe('REJECTED');

    const again = await request(app)
      .put(`/api/vendors/${id}/resubmit`)
      .set(PM)
      .send({ ...NEW_VENDOR, code: '', contact_person: 'Mrs. Kulkarni' })
      .expect(200);
    expect(again.body.vendor.status).toBe('PENDING_APPROVAL');
    expect(again.body.history).toHaveLength(1);
    expect(again.body.history[0].status).toBe('REJECTED');
    db.close();
  });

  it('official vs manual entry: what each registration type requires', async () => {
    const { db, app } = setup();
    const official = { ...NEW_VENDOR, code: 'VEND-020', registration_type: 'OFFICIAL' };
    // Official without GSTIN → refused with a hint to use manual entry
    const r = await request(app).post('/api/vendors').set(PM).send(official).expect(400);
    expect(r.body.error.message).toMatch(/needs the vendor GSTIN.*Manual entry/);
    // Default type is official
    await request(app).post('/api/vendors').set(PM).send({ ...official, registration_type: undefined }).expect(400);
    // Official also needs the PIN code
    const offNoPin = await request(app).post('/api/vendors').set(PM).send({ ...official, gstin: '27AABCU9603R1ZN', pincode: '' }).expect(400);
    expect(offNoPin.body.error.message).toMatch(/PIN code/);
    const ok = await request(app).post('/api/vendors').set(PM)
      .send({ ...official, gstin: '27AABCU9603R1ZN' }).expect(201); // GSTIN + PIN code – no bank details
    expect(ok.body.vendor.pincode).toBe('411026');
    expect(ok.body.vendor.registration_type).toBe('OFFICIAL');
    expect(ok.body.request.details.registration_type).toBe('OFFICIAL');

    // Manual entry: name + phone + address are enough; phone and address are required
    const manual = { code: 'VEND-021', name: 'Shree Ganesh Hardware', state_code: '27', registration_type: 'MANUAL', phone: '9822000000', address: 'Chakan, Pune', pincode: '410501', justification: 'Local urgent purchases' };
    await request(app).post('/api/vendors').set(PM).send({ ...manual, phone: '' }).expect(400);
    await request(app).post('/api/vendors').set(PM).send({ ...manual, address: '' }).expect(400);
    // Manual entry also needs a valid 6-digit PIN code
    const noPin = await request(app).post('/api/vendors').set(PM).send({ ...manual, pincode: '' }).expect(400);
    expect(noPin.body.error.message).toMatch(/PIN code/);
    const badPin = await request(app).post('/api/vendors').set(PM).send({ ...manual, pincode: '41050' }).expect(400);
    expect(badPin.body.error.message).toMatch(/6 digits/);
    const m = await request(app).post('/api/vendors').set(PM).send(manual).expect(201);
    expect(m.body.vendor.registration_type).toBe('MANUAL');
    expect(m.body.vendor.pincode).toBe('410501');
    expect(m.body.vendor.status).toBe('PENDING_APPROVAL'); // still needs Manager / Admin approval
    // Manual entry still validates optional details if they are typed
    // A vendor with a GSTIN must be registered as Official, not Manual entry
    const g = await request(app).post('/api/vendors').set(PM).send({ ...manual, code: 'VEND-022', gstin: '27AABCU9603R1ZN' }).expect(400);
    expect(g.body.error.message).toMatch(/register it as "Official"/);
    db.close();
  });

  it('vendor code is optional – the next VEND number is given automatically', async () => {
    const { db, app } = setup();
    const a = await request(app).post('/api/vendors').set(PM).send({ ...NEW_VENDOR, code: '' }).expect(201);
    expect(a.body.vendor.code).toBe('VEND-004'); // demo data has VEND-001..003
    const b = await request(app).post('/api/vendors').set(PM).send({ ...NEW_VENDOR, code: undefined, name: 'Another Vendor' }).expect(201);
    expect(b.body.vendor.code).toBe('VEND-005');
    const c = await request(app).post('/api/vendors').set(PM).send({ ...NEW_VENDOR, code: 'vend-050', name: 'Own Code' }).expect(201);
    expect(c.body.vendor.code).toBe('VEND-050'); // a typed code is kept
    const d = await request(app).post('/api/vendors').set(PM).send({ ...NEW_VENDOR, code: '', name: 'After Own Code' }).expect(201);
    expect(d.body.vendor.code).toBe('VEND-051');
    // bank details are no longer taken
    expect(a.body.vendor.bank_name).toBeNull();
    db.close();
  });

  it('validates GSTIN / PAN and needs a contact and a reason', async () => {
    const { db, app } = setup();
    const base = { ...NEW_VENDOR, code: 'VEND-012', registration_type: 'OFFICIAL' };
    await request(app).post('/api/vendors').set(PM).send({ ...base, gstin: '29AABCU9603R1ZI' }).expect(400); // state 29 ≠ 27
    await request(app).post('/api/vendors').set(PM).send({ ...base, gstin: '27AABCU9603R1ZM' }).expect(400); // wrong checksum
    await request(app).post('/api/vendors').set(PM).send({ ...base, gstin: '27AABCU9603R1ZN', pan: 'AAAAA1111A' }).expect(400); // PAN mismatch
    const ok = await request(app).post('/api/vendors').set(PM).send({ ...base, gstin: '27AABCU9603R1ZN' }).expect(201);
    expect(ok.body.vendor.pan).toBe('AABCU9603R'); // PAN taken from GSTIN
    await request(app).post('/api/vendors').set(PM).send({ ...base, code: 'VEND-013', gstin: '27AABCU9603R1ZN' }).expect(409); // same GSTIN twice
    const manual = { ...NEW_VENDOR, code: 'VEND-014' };
    const msg = async (body: any, code: number) => (await request(app).post('/api/vendors').set(PM).send(body).expect(code)).body.error.message as string;
    expect(await msg({ ...manual, pan: 'BAD' }, 400)).toMatch(/PAN/);
    expect(await msg({ ...manual, email: 'not-an-email' }, 400)).toMatch(/Email/);
    expect(await msg({ ...manual, justification: '' }, 400)).toMatch(/why this vendor/);
    expect(await msg({ ...manual, code: 'VEND-012' }, 409)).toMatch(/already exists/); // same code twice
    db.close();
  });
});

describe('Owner / Manager approve from the role switcher (decision route)', () => {
  it('lets the Owner approve, blocks the Purchase Manager, and needs a reason to reject', async () => {
    const { db, app } = setup();
    // Owner is PIN-protected: without an Owner session the Owner header is ignored
    const FAKE_OWNER = { 'X-User-Role': 'OWNER', 'X-User-Name': 'Gokul Owner' };
    const owner = await request(app).post('/api/owner/setup').send({ pin: '2468', name: 'Gokul Owner' }).expect(201);
    const OWNER = { ...FAKE_OWNER, 'X-Admin-Token': owner.body.token };
    const v1 = (await request(app).post('/api/vendors').set(PM).send(NEW_VENDOR).expect(201)).body.vendor;
    // Purchase Manager cannot approve; no role → 401
    await request(app).post(`/api/vendors/${v1.id}/decision`).set(PM).send({ decision: 'APPROVE', checklist: ALL }).expect(403);
    await request(app).post(`/api/vendors/${v1.id}/decision`).send({ decision: 'APPROVE', checklist: ALL }).expect(401);
    await request(app).post(`/api/vendors/${v1.id}/decision`).set(FAKE_OWNER).send({ decision: 'APPROVE', checklist: ALL }).expect(401);
    // Owner must tick every check
    await request(app).post(`/api/vendors/${v1.id}/decision`).set(OWNER).send({ decision: 'APPROVE', checklist: { gstin_checked: true } }).expect(422);
    const ok = await request(app).post(`/api/vendors/${v1.id}/decision`).set(OWNER).send({ decision: 'APPROVE', remarks: 'Checked', checklist: ALL }).expect(200);
    expect(ok.body.vendor.status).toBe('ACTIVE');
    expect(ok.body.request.decided_role).toBe('OWNER');
    expect(ok.body.request.decided_by).toBe('Gokul Owner');

    // Manager rejects a second one – reason required
    const v2 = (await request(app).post('/api/vendors').set(PM).send({ ...NEW_VENDOR, code: 'vend-011', name: 'Other Traders', phone: '9822099999' }).expect(201)).body.vendor;
    await request(app).post(`/api/vendors/${v2.id}/decision`).set(MANAGER).send({ decision: 'REJECT' }).expect(400);
    const rej = await request(app).post(`/api/vendors/${v2.id}/decision`).set(MANAGER).send({ decision: 'REJECT', remarks: 'No GST proof' }).expect(200);
    expect(rej.body.vendor.status).toBe('REJECTED');

    // Owner has full access: can also register a vendor and add / remove stock
    await request(app).post('/api/vendors').set(OWNER).send({ ...NEW_VENDOR, code: 'vend-012', name: 'Owner Picked Traders', phone: '9822088888' }).expect(201);
    await request(app).post('/api/vendors').set(FAKE_OWNER).send({ ...NEW_VENDOR, code: 'vend-013', name: 'Sneaky Traders', phone: '9822077777' }).expect(401);
    const adj = { type: 'ADD', product_id: 1, store: 'RAW_MATERIAL_STORE', qty: 5, reason_code: 'OPENING_STOCK', reason: 'Owner opening count' };
    await request(app).post('/api/stock/adjustments').set(FAKE_OWNER).send(adj).expect(403);
    const sa = await request(app).post('/api/stock/adjustments').set(OWNER).send(adj).expect(201);
    expect(sa.body.done_by).toBe('Gokul Owner');
    // Owner PIN is separate from the Admin PIN, and an Owner token cannot act as Admin
    await request(app).post('/api/owner/login').send({ pin: '1111', name: 'X Y' }).expect(401);
    expect((await request(app).get('/api/admin/status').set({ 'X-Admin-Token': owner.body.token })).body.signed_in).toBe(false);
    expect((await request(app).get('/api/owner/status').set({ 'X-Admin-Token': owner.body.token })).body.signed_in).toBe(true);
    db.close();
  });
});

describe('Already-approved vendors become active', () => {
  it('turns an APPROVED (not yet sent) vendor ACTIVE when the app starts', async () => {
    const { activateApprovedVendors } = await import('../src/server/vendors.js');
    const db = createDatabase(':memory:');
    seedDemoData(db);
    db.prepare(`UPDATE vendors SET status='APPROVED', verified=0 WHERE id = 1`).run();
    activateApprovedVendors(db);
    const v = db.prepare(`SELECT status, verified FROM vendors WHERE id = 1`).get() as any;
    expect(v.status).toBe('ACTIVE');
    expect(v.verified).toBe(1);
    db.close();
  });
});
