import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Db, StoreLocation } from './db.js';
import { adjustStock, logAudit, nextSeq, withTx } from './workflow.js';
import { AppError, round2, todayISO } from './validators.js';

/**
 * Admin-only stock adjustment: add stock or remove stock by hand.
 *  - Only a signed-in Admin (PIN checked here on the server) may do it.
 *  - A reason type AND a written reason are mandatory for every adjustment.
 *  - Every adjustment is numbered (SA/FY/0001), moves stock through the stock ledger,
 *    is written to the activity log (daily report) and kept in the adjustment register.
 */

export const ADJUST_REASONS = {
  ADD: {
    COUNT_EXCESS: 'Physical count – more than system',
    OPENING_STOCK: 'Opening stock',
    FOUND: 'Found / recovered',
    RETURN_FROM_LINE: 'Returned unused from production line',
    OTHER: 'Other',
  },
  REMOVE: {
    COUNT_SHORTAGE: 'Physical count – less than system',
    DAMAGED: 'Damaged / broken',
    EXPIRED: 'Expired / spoiled',
    LOST: 'Lost / theft',
    INTERNAL_USE: 'Internal use / sample',
    SCRAP: 'Scrapped',
    OTHER: 'Other',
  },
} as const;
export type AdjustType = keyof typeof ADJUST_REASONS;

/** Stores an admin can adjust (not the Receiving area – that is filled only by purchase entries). */
export const ADJUST_STORES: StoreLocation[] = ['RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE', 'FINISHED_GOODS_STORE', 'WIP_LINE', 'QUARANTINE', 'DAMAGED_HOLD'];

const SESSION_HOURS = 8;
const MAX_TRIES = 5;
const LOCK_MINUTES = 5;
const tries = { count: 0, lockedUntil: 0 };

export function migrateStockAdjust(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_sessions (
      token TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS stock_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('ADD','REMOVE')),
      product_id INTEGER NOT NULL REFERENCES products(id),
      store TEXT NOT NULL,
      qty REAL NOT NULL CHECK (qty > 0),
      qty_before REAL NOT NULL,
      qty_after REAL NOT NULL,
      rate REAL NOT NULL DEFAULT 0,
      value REAL NOT NULL DEFAULT 0,
      reason_code TEXT NOT NULL,
      reason TEXT NOT NULL,
      done_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_stock_adjustments_date ON stock_adjustments(date);
  `);
}

// ---------------------------------------------------------------------------
// Admin PIN + sessions
// ---------------------------------------------------------------------------
const hashPin = (pin: string, salt: string) => scryptSync(pin, salt, 32).toString('hex');

function checkPinFormat(pin: unknown): string {
  const p = String(pin ?? '');
  if (!/^\d{4,8}$/.test(p)) throw new AppError(400, 'BAD_PIN', 'The Admin PIN must be 4 to 8 digits.');
  return p;
}
function checkName(name: unknown): string {
  const n = String(name ?? '').trim().slice(0, 80);
  if (n.length < 2) throw new AppError(400, 'NAME_REQUIRED', 'Enter your name (at least 2 letters).');
  return n;
}

export function adminPinIsSet(db: Db): boolean {
  return !!db.prepare(`SELECT 1 FROM admin_settings WHERE key = 'pin_hash'`).get();
}

function newSession(db: Db, name: string) {
  const token = randomBytes(24).toString('hex');
  db.prepare(`DELETE FROM admin_sessions WHERE expires_at <= datetime('now')`).run();
  db.prepare(`INSERT INTO admin_sessions (token, name, expires_at) VALUES (?, ?, datetime('now', ?))`).run(token, name, `+${SESSION_HOURS} hours`);
  return { token, name, hours: SESSION_HOURS };
}

/** First time only: create the Admin PIN. */
export function setupAdminPin(db: Db, body: { pin?: unknown; name?: unknown }) {
  const pin = checkPinFormat(body.pin);
  const name = checkName(body.name);
  return withTx(db, () => {
    if (adminPinIsSet(db)) throw new AppError(409, 'PIN_EXISTS', 'The Admin PIN is already set. Sign in with it.');
    const salt = randomBytes(16).toString('hex');
    db.prepare(`INSERT INTO admin_settings (key, value) VALUES ('pin_salt', ?), ('pin_hash', ?)`).run(salt, hashPin(pin, salt));
    return newSession(db, name);
  });
}

function pinMatches(db: Db, pin: string): boolean {
  const salt = (db.prepare(`SELECT value FROM admin_settings WHERE key = 'pin_salt'`).get() as any)?.value;
  const hash = (db.prepare(`SELECT value FROM admin_settings WHERE key = 'pin_hash'`).get() as any)?.value;
  if (!salt || !hash) return false;
  return timingSafeEqual(Buffer.from(hashPin(pin, salt), 'hex'), Buffer.from(hash, 'hex'));
}

function guardTries() {
  if (Date.now() < tries.lockedUntil) {
    const mins = Math.ceil((tries.lockedUntil - Date.now()) / 60000);
    throw new AppError(429, 'LOCKED', `Too many wrong PINs. Admin sign-in is locked for ${mins} more minute${mins === 1 ? '' : 's'}.`);
  }
}
function wrongPin(): never {
  tries.count += 1;
  if (tries.count >= MAX_TRIES) {
    tries.count = 0;
    tries.lockedUntil = Date.now() + LOCK_MINUTES * 60000;
    throw new AppError(429, 'LOCKED', `Wrong PIN ${MAX_TRIES} times. Admin sign-in is locked for ${LOCK_MINUTES} minutes.`);
  }
  throw new AppError(401, 'WRONG_PIN', `Wrong Admin PIN. ${MAX_TRIES - tries.count} tr${MAX_TRIES - tries.count === 1 ? 'y' : 'ies'} left.`);
}

export function adminLogin(db: Db, body: { pin?: unknown; name?: unknown }) {
  guardTries();
  const name = checkName(body.name);
  if (!adminPinIsSet(db)) throw new AppError(409, 'NO_PIN', 'No Admin PIN yet. Create one first.');
  const pin = String(body.pin ?? '');
  if (!/^\d{4,8}$/.test(pin) || !pinMatches(db, pin)) wrongPin();
  tries.count = 0;
  return newSession(db, name);
}

export function adminLogout(db: Db, token: string) {
  if (token) db.prepare(`DELETE FROM admin_sessions WHERE token = ?`).run(token);
}

/** The signed-in Admin for this token, or null. */
export function adminSession(db: Db, token: string): { name: string } | null {
  if (!token || !/^[0-9a-f]{48}$/.test(token)) return null;
  const s = db.prepare(`SELECT name FROM admin_sessions WHERE token = ? AND expires_at > datetime('now')`).get(token) as any;
  return s ? { name: s.name } : null;
}

export function requireAdmin(db: Db, token: string): { name: string } {
  const s = adminSession(db, token);
  if (!s) throw new AppError(403, 'ADMIN_ONLY', 'Only the Admin can add or remove stock. Switch to Admin (with the Admin PIN) at the top of the page.');
  return s;
}

export function changeAdminPin(db: Db, token: string, body: { old_pin?: unknown; new_pin?: unknown }) {
  const who = requireAdmin(db, token);
  guardTries();
  const oldPin = String(body.old_pin ?? '');
  if (!pinMatches(db, oldPin)) wrongPin();
  tries.count = 0;
  const pin = checkPinFormat(body.new_pin);
  const salt = randomBytes(16).toString('hex');
  withTx(db, () => {
    db.prepare(`UPDATE admin_settings SET value = ? WHERE key = 'pin_salt'`).run(salt);
    db.prepare(`UPDATE admin_settings SET value = ? WHERE key = 'pin_hash'`).run(hashPin(pin, salt));
    db.prepare(`DELETE FROM admin_sessions WHERE token <> ?`).run(token); // sign everyone else out
  });
  return { ok: true, name: who.name };
}

// ---------------------------------------------------------------------------
// Stock adjustment
// ---------------------------------------------------------------------------
function lastRate(db: Db, productId: number): number {
  const r = db.prepare(
    `SELECT l.rate FROM purchase_entry_lines l JOIN purchase_entries e ON e.id = l.entry_id
     WHERE l.product_id = ? ORDER BY e.date DESC, e.id DESC LIMIT 1`,
  ).get(productId) as any;
  return Number(r?.rate ?? 0);
}

export function createStockAdjustment(
  db: Db,
  token: string,
  input: { type?: unknown; product_id?: unknown; store?: unknown; qty?: unknown; reason_code?: unknown; reason?: unknown },
) {
  const admin = requireAdmin(db, token);
  const type = String(input.type ?? '') as AdjustType;
  if (type !== 'ADD' && type !== 'REMOVE') throw new AppError(400, 'BAD_TYPE', 'Choose Add stock or Remove stock.');
  const productId = Number(input.product_id);
  if (!Number.isInteger(productId) || productId <= 0) throw new AppError(400, 'PRODUCT_REQUIRED', 'Choose the product.');
  const store = String(input.store ?? '') as StoreLocation;
  if (!ADJUST_STORES.includes(store)) throw new AppError(400, 'STORE_REQUIRED', 'Choose the store.');
  const qty = round2(Number(input.qty));
  if (!Number.isFinite(qty) || qty <= 0) throw new AppError(400, 'BAD_QTY', 'Enter a quantity more than 0.');
  const reasonCode = String(input.reason_code ?? '');
  const reasons = ADJUST_REASONS[type] as Record<string, string>;
  if (!(reasonCode in reasons)) throw new AppError(400, 'REASON_TYPE_REQUIRED', 'Choose why the stock is being ' + (type === 'ADD' ? 'added.' : 'removed.'));
  const reason = String(input.reason ?? '').trim().replace(/\s+/g, ' ').slice(0, 300);
  if (reason.length < 5) throw new AppError(400, 'REASON_REQUIRED', 'Write the reason (at least 5 letters) – it is mandatory.');

  return withTx(db, () => {
    const product = db.prepare(`SELECT id, sku, name, unit FROM products WHERE id = ?`).get(productId) as any;
    if (!product) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
    const before = Number((db.prepare(`SELECT qty FROM stock_balances WHERE product_id = ? AND store = ?`).get(productId, store) as any)?.qty ?? 0);
    if (type === 'REMOVE' && qty > before) {
      throw new AppError(422, 'INSUFFICIENT_STOCK', `Only ${before} ${product.unit} of ${product.name} is in this store – you cannot remove ${qty}.`);
    }
    const delta = type === 'ADD' ? qty : -qty;
    const after = round2(before + delta);
    const rate = lastRate(db, productId);
    const value = round2(qty * rate);
    const number = nextSeq(db, 'stock_adjustments', 'SA');
    const res = db.prepare(
      `INSERT INTO stock_adjustments (number, date, type, product_id, store, qty, qty_before, qty_after, rate, value, reason_code, reason, done_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(number, todayISO(), type, productId, store, qty, before, after, rate, value, reasonCode, reason, admin.name);
    const id = Number(res.lastInsertRowid);
    const why = `${reasons[reasonCode]} – ${reason}`;
    adjustStock(db, {
      productId, store, delta, movementType: type === 'ADD' ? 'ADMIN_ADD' : 'ADMIN_REMOVE',
      refType: 'stock_adjustment', refId: id, refNumber: number, notes: `${why} (by ${admin.name}, Admin)`,
    });
    logAudit(db, 'STOCK_CONTROL', type === 'ADD' ? 'ADMIN_STOCK_ADD' : 'ADMIN_STOCK_REMOVE', 'stock_adjustment', id,
      `${admin.name} (Admin) ${type === 'ADD' ? 'added' : 'removed'} ${qty} ${product.unit} of ${product.sku} ${product.name} ${type === 'ADD' ? 'to' : 'from'} ${store}: ${before} → ${after}. Reason: ${why}`);
    return getStockAdjustment(db, id);
  });
}

const SELECT_ADJ = `SELECT a.*, p.sku, p.name AS product_name, p.unit FROM stock_adjustments a JOIN products p ON p.id = a.product_id`;
const withLabel = (r: any) => r && ({ ...r, reason_label: (ADJUST_REASONS as any)[r.type]?.[r.reason_code] ?? r.reason_code });

export function getStockAdjustment(db: Db, id: number) {
  const r = db.prepare(`${SELECT_ADJ} WHERE a.id = ?`).get(id);
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Stock adjustment not found.');
  return withLabel(r);
}

const isDate = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

/** Adjustment register for a date range (both days included), newest first, with totals. */
export function listStockAdjustments(db: Db, q: { from?: unknown; to?: unknown; type?: unknown }) {
  const from = isDate(q.from) ? String(q.from) : '0000-01-01';
  const to = isDate(q.to) ? String(q.to) : '9999-12-31';
  const type = q.type === 'ADD' || q.type === 'REMOVE' ? q.type : null;
  const rows = (db.prepare(
    `${SELECT_ADJ} WHERE a.date BETWEEN ? AND ? ${type ? 'AND a.type = ?' : ''} ORDER BY a.id DESC`,
  ).all(...(type ? [from, to, type] : [from, to])) as any[]).map(withLabel);
  const sum = (t: string, k: 'qty' | 'value') => round2(rows.filter((r) => r.type === t).reduce((s, r) => s + r[k], 0));
  const byReason = new Map<string, { type: string; reason_code: string; reason_label: string; count: number; value: number }>();
  for (const r of rows) {
    const k = `${r.type}:${r.reason_code}`;
    const x = byReason.get(k) ?? { type: r.type, reason_code: r.reason_code, reason_label: r.reason_label, count: 0, value: 0 };
    x.count += 1; x.value = round2(x.value + r.value);
    byReason.set(k, x);
  }
  return {
    from: isDate(q.from) ? from : null, to: isDate(q.to) ? to : null,
    rows,
    totals: {
      count: rows.length,
      added: rows.filter((r) => r.type === 'ADD').length, removed: rows.filter((r) => r.type === 'REMOVE').length,
      added_value: sum('ADD', 'value'), removed_value: sum('REMOVE', 'value'),
    },
    by_reason: [...byReason.values()].sort((a, b) => a.type.localeCompare(b.type) || b.value - a.value),
  };
}

export function stockAdjustmentsCsv(db: Db, q: { from?: unknown; to?: unknown; type?: unknown }): string {
  const rep = listStockAdjustments(db, q);
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [
    esc(`Stock adjustment register (Admin) ${rep.from ?? 'start'} to ${rep.to ?? 'today'}`),
    '',
    ['No.', 'Date', 'Time', 'Type', 'Item code', 'Product', 'Store', 'Qty', 'Unit', 'Before', 'After', 'Rate (₹)', 'Value (₹)', 'Reason type', 'Reason', 'Done by'].map(esc).join(','),
    ...rep.rows.map((r) => [
      r.number, r.date, String(r.created_at).slice(11, 16), r.type === 'ADD' ? 'Added' : 'Removed', r.sku, r.product_name, r.store,
      r.qty, r.unit, r.qty_before, r.qty_after, r.rate, r.value, r.reason_label, r.reason, r.done_by,
    ].map(esc).join(',')),
    '',
    ['Total added (₹)', rep.totals.added_value].map(esc).join(','),
    ['Total removed (₹)', rep.totals.removed_value].map(esc).join(','),
  ];
  return '﻿' + lines.join('\r\n') + '\r\n';
}
