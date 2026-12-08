import type { Db } from './db.js';
import { AppError, validateGstin } from './validators.js';
import { logAudit, nextSeq, withTx } from './workflow.js';

/**
 * Vendor onboarding with official approval:
 *
 *   Purchase Manager submits registration ─▶ PENDING_APPROVAL
 *   Manager / Admin approves (checklist + remarks) ─▶ APPROVED     or rejects (reason) ─▶ REJECTED ─▶ edit & resubmit
 *   Purchase Manager sends the acceptance to the vendor ─▶ ACTIVE (vendor can now be used for quotations / POs / invoices)
 */

export const ROLES = ['PURCHASE_MANAGER', 'MANAGER', 'ADMIN', 'OWNER'] as const;
/** Who may approve or reject a vendor raised by the Purchase Manager */
export const APPROVER_ROLES = ['OWNER', 'MANAGER', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];
export type Actor = { role: Role; name: string };

export const VENDOR_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'ACTIVE'] as const;
export type VendorStatus = (typeof VENDOR_STATUSES)[number];

export const REGISTRATION_TYPES = ['OFFICIAL', 'MANUAL'] as const;
export type RegistrationType = (typeof REGISTRATION_TYPES)[number];

export const SEND_CHANNELS = ['EMAIL', 'WHATSAPP', 'PRINTED_LETTER', 'IN_PERSON'] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];

export const CHECKLIST_ITEMS = [
  { key: 'gstin_checked', label: 'GSTIN / registration status checked (or vendor confirmed unregistered)' },
  { key: 'pan_checked', label: 'PAN checked against the GSTIN / documents' },
  { key: 'address_checked', label: 'Address and contact person confirmed' },
  { key: 'terms_agreed', label: 'Vendor details complete and the reason for registration accepted' },
] as const;

const ROLE_LABEL: Record<Role, string> = { PURCHASE_MANAGER: 'Purchase Manager', MANAGER: 'Manager', ADMIN: 'Admin', OWNER: 'Owner' };
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export type VendorInput = {
  /** OFFICIAL: GSTIN required (PAN is taken from it). MANUAL: only name, phone and address required. */
  registration_type?: RegistrationType;
  /** Optional – the next VEND-### code is assigned when left empty. */
  code?: string;
  name: string;
  gstin?: string;
  state_code: string;
  pan?: string;
  contact_person?: string;
  email?: string;
  phone?: string;
  address?: string;
  /** 6-digit PIN code – required for manual entry. */
  pincode?: string;
  payment_terms?: string;
  supply_category?: string;
  justification: string;
};

// ---------------------------------------------------------------------------
// Schema (added to existing databases without losing data)
// ---------------------------------------------------------------------------
/**
 * The "send acceptance to vendor" step was removed (the vendor is informed by hand).
 * Vendors already approved but not yet sent become ACTIVE once.
 */
export function activateApprovedVendors(db: Db): void {
  const rows = db.prepare(
    `SELECT v.id, v.name, (SELECT decided_by FROM vendor_approvals a WHERE a.vendor_id = v.id AND a.status = 'APPROVED' ORDER BY a.id DESC LIMIT 1) AS decided_by
     FROM vendors v WHERE v.status = 'APPROVED'`,
  ).all() as Array<{ id: number; name: string; decided_by: string | null }>;
  for (const r of rows) {
    db.prepare(`UPDATE vendors SET status='ACTIVE', verified=1, verified_by=?, verified_at=datetime('now') WHERE id=?`).run(r.decided_by, r.id);
    logAudit(db, 'SUPPLIER_VERIFICATION', 'ACTIVATE_VENDOR', 'vendor', r.id, `${r.name} made ACTIVE – approval is now the last step (vendor informed by hand).`);
  }
}

export function migrateVendorOnboarding(db: Db): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(vendors)`).all() as Array<{ name: string }>).map((c) => c.name));
  const add = (name: string, def: string) => {
    if (!cols.has(name)) db.exec(`ALTER TABLE vendors ADD COLUMN ${name} ${def}`);
  };
  add('status', `TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'`);
  add('pan', 'TEXT');
  add('contact_person', 'TEXT');
  add('supply_category', 'TEXT');
  add('bank_name', 'TEXT');
  add('bank_account', 'TEXT');
  add('ifsc', 'TEXT');
  add('pincode', 'TEXT');
  if (!cols.has('registration_type')) {
    db.exec(`ALTER TABLE vendors ADD COLUMN registration_type TEXT NOT NULL DEFAULT 'OFFICIAL'`);
    // existing vendors without a GSTIN were effectively manual entries
    db.exec(`UPDATE vendors SET registration_type = CASE WHEN gstin IS NULL OR gstin = '' THEN 'MANUAL' ELSE 'OFFICIAL' END`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS vendor_approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
      details_json TEXT NOT NULL,
      justification TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      requested_role TEXT NOT NULL,
      requested_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_by TEXT,
      decided_role TEXT,
      decided_at TEXT,
      remarks TEXT,
      checklist_json TEXT,
      sent_by TEXT,
      sent_at TEXT,
      sent_channel TEXT,
      sent_to TEXT,
      sent_reference TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_vendor_approvals_vendor ON vendor_approvals(vendor_id);
  `);

  // Vendors created before this module: verified ones stay usable, the rest wait for approval
  if (!cols.has('status')) {
    db.exec(`UPDATE vendors SET status = CASE WHEN verified = 1 THEN 'ACTIVE' ELSE 'PENDING_APPROVAL' END`);
  }
  const orphans = db.prepare(
    `SELECT * FROM vendors v WHERE v.status = 'PENDING_APPROVAL' AND NOT EXISTS (SELECT 1 FROM vendor_approvals a WHERE a.vendor_id = v.id)`,
  ).all() as any[];
  for (const v of orphans) {
    insertRequest(db, v, 'Registered before the approval process was introduced – needs manager approval.', {
      role: 'PURCHASE_MANAGER',
      name: 'Purchase Manager',
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
export function requireRole(actor: Actor | null, allowed: readonly Role[], action: string): Actor {
  if (!actor) throw new AppError(401, 'WHO_ARE_YOU', 'Choose who you are working as (role and name) at the top of the page.');
  if (!allowed.includes(actor.role)) {
    throw new AppError(403, 'NOT_ALLOWED', `Only ${allowed.map((r) => ROLE_LABEL[r]).join(' / ')} can ${action}. You are working as ${ROLE_LABEL[actor.role]}.`);
  }
  return actor;
}

function clean(s?: string | null) {
  const t = (s ?? '').trim();
  return t === '' ? null : t;
}

function validateDetails(input: VendorInput) {
  const gstin = clean(input.gstin)?.toUpperCase() ?? null;
  const pan = clean(input.pan)?.toUpperCase() ?? null;
  const type: RegistrationType = input.registration_type === 'MANUAL' ? 'MANUAL' : 'OFFICIAL';
  if (type === 'OFFICIAL') {
    if (!gstin) throw new AppError(400, 'OFFICIAL_DETAILS_REQUIRED', 'Official registration needs the vendor GSTIN. If the vendor has no GSTIN, choose "Manual entry".');
  } else {
    if (gstin) throw new AppError(400, 'GSTIN_ON_MANUAL', 'This vendor has a GSTIN – register it as "Official" instead of "Manual entry".');
    if (!clean(input.phone)) throw new AppError(400, 'PHONE_REQUIRED', 'Manual entry needs the vendor phone number.');
    if (!clean(input.address)) throw new AppError(400, 'ADDRESS_REQUIRED', 'Manual entry needs the vendor address.');
  }
  if (!/^[0-9]{2}$/.test(input.state_code)) throw new AppError(400, 'INVALID_STATE', 'State code must be 2 digits (e.g. 27 for Maharashtra).');
  if (gstin) {
    const v = validateGstin(gstin);
    if (!v.valid) throw new AppError(400, 'INVALID_GSTIN', v.reason!);
    if (v.stateCode !== input.state_code) {
      throw new AppError(400, 'STATE_GSTIN_MISMATCH', `GSTIN state code (${v.stateCode}) does not match vendor state code (${input.state_code}).`);
    }
    if (pan && gstin.slice(2, 12) !== pan) throw new AppError(400, 'PAN_GSTIN_MISMATCH', `PAN ${pan} does not match the PAN inside the GSTIN (${gstin.slice(2, 12)}).`);
  }
  const pincode = clean(input.pincode);
  if (!pincode) throw new AppError(400, 'PINCODE_REQUIRED', 'Enter the vendor PIN code (6 digits).');
  if (pincode && !/^[1-9][0-9]{5}$/.test(pincode)) throw new AppError(400, 'INVALID_PINCODE', 'PIN code must be 6 digits, e.g. 411001.');
  if (pan && !PAN_REGEX.test(pan)) throw new AppError(400, 'INVALID_PAN', 'PAN must be 10 characters, e.g. AABCU9603R.');
  const email = clean(input.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(400, 'INVALID_EMAIL', 'Email address is not valid.');
  if (!clean(input.justification)) throw new AppError(400, 'JUSTIFICATION_REQUIRED', 'Say why this vendor is needed – the manager sees it on the approval form.');
  if (!clean(input.email) && !clean(input.phone)) throw new AppError(400, 'CONTACT_REQUIRED', 'Enter the vendor email or phone – the acceptance is sent there after approval.');
  return {
    registration_type: type,
    code: clean(input.code)?.toUpperCase() ?? null,
    name: input.name.trim(),
    gstin,
    state_code: input.state_code,
    pan: pan ?? (gstin ? gstin.slice(2, 12) : null),
    contact_person: clean(input.contact_person),
    email,
    phone: clean(input.phone),
    address: clean(input.address),
    pincode,
    payment_terms: clean(input.payment_terms) ?? 'Net 30',
    supply_category: clean(input.supply_category),
  };
}

/** Next free vendor code: VEND-001, VEND-002 … (one more than the highest VEND-number in use). */
function nextVendorCode(db: Db): string {
  const rows = db.prepare(`SELECT code FROM vendors WHERE code LIKE 'VEND-%'`).all() as Array<{ code: string }>;
  const max = rows.reduce((m, r) => { const n = /^VEND-(\d+)$/.exec(r.code); return n ? Math.max(m, Number(n[1])) : m; }, 0);
  return `VEND-${String(max + 1).padStart(3, '0')}`;
}

function snapshot(v: any) {
  const { id, registration_type, code, name, gstin, state_code, pan, contact_person, email, phone, address, pincode, payment_terms, supply_category, bank_name, bank_account, ifsc } = v;
  return JSON.stringify({ id, registration_type, code, name, gstin, state_code, pan, contact_person, email, phone, address, pincode, payment_terms, supply_category, bank_name, bank_account, ifsc });
}

function insertRequest(db: Db, vendor: any, justification: string, actor: Actor) {
  const number = nextSeq(db, 'vendor_approvals', 'VAR');
  const r = db.prepare(
    `INSERT INTO vendor_approvals (number, vendor_id, details_json, justification, requested_by, requested_role) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(number, vendor.id, snapshot(vendor), justification, actor.name, actor.role);
  return { id: Number(r.lastInsertRowid), number };
}

function currentRequest(db: Db, vendorId: number) {
  return db.prepare(`SELECT * FROM vendor_approvals WHERE vendor_id = ? ORDER BY id DESC LIMIT 1`).get(vendorId) as any;
}

function getVendorRow(db: Db, vendorId: number) {
  const v = db.prepare(`SELECT * FROM vendors WHERE id = ?`).get(vendorId) as any;
  if (!v) throw new AppError(404, 'NOT_FOUND', 'Vendor not found.');
  return v;
}

function parseRequest(r: any) {
  if (!r) return null;
  return { ...r, details: JSON.parse(r.details_json), checklist: r.checklist_json ? JSON.parse(r.checklist_json) : null };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** Step 1 – Purchase Manager submits the registration. The vendor cannot be used until approved AND sent. */
export function registerVendor(db: Db, actor: Actor | null, input: VendorInput) {
  const who = requireRole(actor, ['PURCHASE_MANAGER'], 'register a vendor');
  const d = validateDetails(input);
  return withTx(db, () => {
    const code = d.code ?? nextVendorCode(db);
    if (db.prepare(`SELECT 1 FROM vendors WHERE code = ?`).get(code)) throw new AppError(409, 'DUPLICATE_CODE', `Vendor code ${code} already exists.`);
    if (d.gstin) {
      const dup = db.prepare(`SELECT name FROM vendors WHERE gstin = ?`).get(d.gstin) as any;
      if (dup) throw new AppError(409, 'DUPLICATE_GSTIN', `GSTIN ${d.gstin} is already registered for ${dup.name}.`);
    }
    const res = db.prepare(
      `INSERT INTO vendors (registration_type, code, name, gstin, state_code, pan, contact_person, email, phone, address, pincode, payment_terms, supply_category, verified, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'PENDING_APPROVAL')`,
    ).run(d.registration_type, code, d.name, d.gstin, d.state_code, d.pan, d.contact_person, d.email, d.phone, d.address, d.pincode, d.payment_terms, d.supply_category);
    const id = Number(res.lastInsertRowid);
    const req = insertRequest(db, getVendorRow(db, id), input.justification.trim(), who);
    logAudit(db, 'SUPPLIER_VERIFICATION', 'SUBMIT_VENDOR', 'vendor', id, `${who.name} (${ROLE_LABEL[who.role]}) submitted ${d.registration_type === 'MANUAL' ? 'manual-entry' : 'official'} vendor ${d.name} for approval – ${req.number}.`);
    return getApprovalForm(db, id);
  });
}

/** Rejected vendors can be corrected and sent for approval again (a new request number is created). */
export function resubmitVendor(db: Db, actor: Actor | null, vendorId: number, input: VendorInput) {
  const who = requireRole(actor, ['PURCHASE_MANAGER'], 'resubmit a vendor');
  const d = validateDetails(input);
  return withTx(db, () => {
    const v = getVendorRow(db, vendorId);
    if (v.status !== 'REJECTED') throw new AppError(400, 'INVALID_STATUS', `Only rejected vendors can be resubmitted (this one is ${v.status}).`);
    const code = d.code ?? v.code;
    if (db.prepare(`SELECT 1 FROM vendors WHERE code = ? AND id <> ?`).get(code, vendorId)) throw new AppError(409, 'DUPLICATE_CODE', `Vendor code ${code} already exists.`);
    if (d.gstin && db.prepare(`SELECT 1 FROM vendors WHERE gstin = ? AND id <> ?`).get(d.gstin, vendorId)) throw new AppError(409, 'DUPLICATE_GSTIN', `GSTIN ${d.gstin} is already registered.`);
    db.prepare(
      `UPDATE vendors SET registration_type=?, code=?, name=?, gstin=?, state_code=?, pan=?, contact_person=?, email=?, phone=?, address=?, pincode=?, status='PENDING_APPROVAL', verified=0 WHERE id=?`,
    ).run(d.registration_type, code, d.name, d.gstin, d.state_code, d.pan, d.contact_person, d.email, d.phone, d.address, d.pincode, vendorId);
    const req = insertRequest(db, getVendorRow(db, vendorId), input.justification.trim(), who);
    logAudit(db, 'SUPPLIER_VERIFICATION', 'RESUBMIT_VENDOR', 'vendor', vendorId, `${who.name} resubmitted vendor ${d.name} for approval – ${req.number}.`);
    return getApprovalForm(db, vendorId);
  });
}

/** Step 2 – Owner / Manager officially approves (all checks confirmed) or rejects (reason required). */
export function decideVendor(
  db: Db,
  actor: Actor | null,
  vendorId: number,
  input: { decision: 'APPROVE' | 'REJECT'; remarks?: string; checklist?: Record<string, boolean> },
) {
  const who = requireRole(actor, APPROVER_ROLES, 'approve or reject vendors');
  return withTx(db, () => {
    const v = getVendorRow(db, vendorId);
    const req = currentRequest(db, vendorId);
    if (v.status !== 'PENDING_APPROVAL' || !req || req.status !== 'PENDING') {
      throw new AppError(400, 'INVALID_STATUS', `This vendor is not waiting for approval (status: ${v.status}).`);
    }
    if (req.requested_by.trim().toLowerCase() === who.name.trim().toLowerCase()) {
      throw new AppError(403, 'SELF_APPROVAL', 'You submitted this vendor – a different person must approve or reject it.');
    }
    const remarks = clean(input.remarks);
    const checklist: Record<string, boolean> = {};
    for (const item of CHECKLIST_ITEMS) checklist[item.key] = !!input.checklist?.[item.key];

    if (input.decision === 'APPROVE') {
      const missing = CHECKLIST_ITEMS.filter((i) => !checklist[i.key]);
      if (missing.length) {
        throw new AppError(422, 'CHECKLIST_INCOMPLETE', `Tick every check before approving. Not confirmed: ${missing.map((m) => m.label.split(' (')[0]).join('; ')}.`);
      }
      db.prepare(
        `UPDATE vendor_approvals SET status='APPROVED', decided_by=?, decided_role=?, decided_at=datetime('now'), remarks=?, checklist_json=? WHERE id=?`,
      ).run(who.name, who.role, remarks, JSON.stringify(checklist), req.id);
      // Approval is the last step: the vendor is active at once (the vendor is told outside the app, by hand)
      db.prepare(`UPDATE vendors SET status='ACTIVE', verified=1, verified_by=?, verified_at=datetime('now') WHERE id=?`).run(who.name, vendorId);
      logAudit(db, 'SUPPLIER_VERIFICATION', 'APPROVE_VENDOR', 'vendor', vendorId, `${who.name} (${ROLE_LABEL[who.role]}) approved vendor ${v.name} – ${req.number}. Vendor is now ACTIVE.`);
    } else {
      if (!remarks) throw new AppError(400, 'REASON_REQUIRED', 'Write the reason for rejecting – the Purchase Manager sees it.');
      db.prepare(
        `UPDATE vendor_approvals SET status='REJECTED', decided_by=?, decided_role=?, decided_at=datetime('now'), remarks=?, checklist_json=? WHERE id=?`,
      ).run(who.name, who.role, remarks, JSON.stringify(checklist), req.id);
      db.prepare(`UPDATE vendors SET status='REJECTED', verified=0 WHERE id=?`).run(vendorId);
      logAudit(db, 'SUPPLIER_VERIFICATION', 'REJECT_VENDOR', 'vendor', vendorId, `${who.name} (${ROLE_LABEL[who.role]}) rejected vendor ${v.name} – ${req.number}: ${remarks}`);
    }
    return getApprovalForm(db, vendorId);
  });
}


// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Everything the approval form shows: vendor, the current request, earlier requests and the audit trail. */
export function getApprovalForm(db: Db, vendorId: number) {
  const vendor = getVendorRow(db, vendorId);
  const requests = (db.prepare(`SELECT * FROM vendor_approvals WHERE vendor_id = ? ORDER BY id DESC`).all(vendorId) as any[]).map(parseRequest);
  const trail = db.prepare(`SELECT * FROM audit_logs WHERE entity_type = 'vendor' AND entity_id = ? ORDER BY id`).all(vendorId);
  return { vendor, request: requests[0] ?? null, history: requests.slice(1), trail, checklist_items: CHECKLIST_ITEMS };
}

export function listApprovals(db: Db, status?: string) {
  const rows = db.prepare(
    `SELECT a.*, v.name AS vendor_name, v.code AS vendor_code, v.status AS vendor_status
     FROM vendor_approvals a JOIN vendors v ON v.id = a.vendor_id
     ${status ? 'WHERE a.status = ?' : ''} ORDER BY a.id DESC`,
  );
  return (status ? rows.all(status) : rows.all()) as any[];
}
