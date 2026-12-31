import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';
import { logAudit, withTx } from './workflow.js';
import { AppError } from './validators.js';
import { ACCESS_TAB_IDS, STAFF_ROLES, accessLabel, type AccessTab, type StaffRole } from '../shared/access.js';

/**
 * Employee logins. The Owner or the Admin (signed in with their PIN) creates a login for each employee:
 * name, username, password, role and the tabs that employee may open. The employee then signs in with the
 * username and password; the server takes the role and name from the login, never from the browser.
 */
const SESSION_HOURS = 12;
const MAX_TRIES = 5;
const LOCK_MINUTES = 5;
const ROLE_LABEL: Record<StaffRole, string> = { PURCHASE_MANAGER: 'Purchase Manager', MANAGER: 'Manager', ADMIN: 'Admin' };

export type StaffUser = {
  id: number; name: string; username: string; role: StaffRole; tabs: AccessTab[]; active: boolean;
  created_by: string | null; created_at: string; updated_at: string | null; last_login_at: string | null;
};

export function migrateUsers(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      role TEXT NOT NULL CHECK (role IN ('PURCHASE_MANAGER','MANAGER','ADMIN')),
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      tabs TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS user_sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
  `);

  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'app_users'`).get() as { sql?: string } | undefined;
  if (row?.sql && !row.sql.includes("'ADMIN'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN;
      DROP TABLE IF EXISTS app_users_new;
      CREATE TABLE app_users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        role TEXT NOT NULL CHECK (role IN ('PURCHASE_MANAGER','MANAGER','ADMIN')),
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        tabs TEXT NOT NULL DEFAULT '[]',
        active INTEGER NOT NULL DEFAULT 1,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT,
        last_login_at TEXT
      );
      INSERT INTO app_users_new (id, name, username, role, password_salt, password_hash, tabs, active, created_by, created_at, updated_at, last_login_at)
      SELECT id, name, username, role, password_salt, password_hash, tabs, active, created_by, created_at, updated_at, last_login_at FROM app_users;
      DROP TABLE app_users;
      ALTER TABLE app_users_new RENAME TO app_users;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }
}

const hash = (pw: string, salt: string) => scryptSync(pw, salt, 32).toString('hex');
const parseTabs = (s: string): AccessTab[] => {
  try { const a = JSON.parse(s); return Array.isArray(a) ? ACCESS_TAB_IDS.filter((t) => a.includes(t)) : []; } catch { return []; }
};
const toUser = (r: any): StaffUser => ({
  id: r.id, name: r.name, username: r.username, role: r.role, tabs: parseTabs(r.tabs), active: !!r.active,
  created_by: r.created_by ?? null, created_at: r.created_at, updated_at: r.updated_at ?? null, last_login_at: r.last_login_at ?? null,
});
const COLS = `id, name, username, role, tabs, active, created_by, created_at, updated_at, last_login_at`;

// ---- checks ----
function cleanName(v: unknown): string {
  const n = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (n.length < 2) throw new AppError(400, 'NAME_REQUIRED', 'Enter the employee’s name (at least 2 letters).');
  if (n.length > 80) throw new AppError(400, 'NAME_TOO_LONG', 'Name can be at most 80 letters.');
  return n;
}
function cleanUsername(v: unknown): string {
  const u = String(v ?? '').trim();
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(u)) throw new AppError(400, 'BAD_USERNAME', 'Username must be 3 to 32 letters or numbers (you can also use . _ -), with no spaces.');
  return u;
}
function cleanPassword(v: unknown): string {
  const p = String(v ?? '');
  if (p.length < 6) throw new AppError(400, 'WEAK_PASSWORD', 'Password must be at least 6 characters.');
  if (p.length > 64) throw new AppError(400, 'LONG_PASSWORD', 'Password can be at most 64 characters.');
  if (/^\s|\s$/.test(p)) throw new AppError(400, 'BAD_PASSWORD', 'Password cannot start or end with a space.');
  return p;
}
function cleanRole(v: unknown): StaffRole {
  if (!(STAFF_ROLES as readonly unknown[]).includes(v)) throw new AppError(400, 'BAD_ROLE', 'Choose the role: Purchase Manager, Manager, or Admin.');
  return v as StaffRole;
}
function cleanTabs(v: unknown): AccessTab[] {
  if (!Array.isArray(v)) throw new AppError(400, 'TABS_REQUIRED', 'Tick at least one tab this employee can open.');
  const bad = v.find((t) => !(ACCESS_TAB_IDS as unknown[]).includes(t));
  if (bad !== undefined) throw new AppError(400, 'BAD_TAB', `Unknown tab: ${String(bad)}.`);
  const tabs = ACCESS_TAB_IDS.filter((t) => v.includes(t));
  if (!tabs.length) throw new AppError(400, 'TABS_REQUIRED', 'Tick at least one tab this employee can open.');
  return tabs;
}

// ---- Owner / Admin: manage logins ----
export function listUsers(db: Db): StaffUser[] {
  return (db.prepare(`SELECT ${COLS} FROM app_users ORDER BY active DESC, name COLLATE NOCASE`).all() as any[]).map(toUser);
}
export function getUser(db: Db, id: number): StaffUser {
  const r = db.prepare(`SELECT ${COLS} FROM app_users WHERE id = ?`).get(id);
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Login not found.');
  return toUser(r);
}
/** Has the Owner / Admin made any employee login yet? From then on employees must sign in with one. */
export function staffLoginsInUse(db: Db): boolean {
  return !!db.prepare(`SELECT 1 FROM app_users LIMIT 1`).get();
}

export function createUser(db: Db, by: string, body: any): StaffUser {
  const name = cleanName(body?.name);
  const username = cleanUsername(body?.username);
  const password = cleanPassword(body?.password);
  const role = cleanRole(body?.role);
  const tabs = cleanTabs(body?.tabs);
  return withTx(db, () => {
    if (db.prepare(`SELECT 1 FROM app_users WHERE username = ?`).get(username)) throw new AppError(409, 'USERNAME_TAKEN', `The username “${username}” is already used. Choose another.`);
    const salt = randomBytes(16).toString('hex');
    const id = Number(db.prepare(
      `INSERT INTO app_users (name, username, role, password_salt, password_hash, tabs, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(name, username, role, salt, hash(password, salt), JSON.stringify(tabs), by).lastInsertRowid);
    logAudit(db, 'MASTERS', 'CREATE_USER', 'app_user', id, `Login “${username}” made for ${name} (${ROLE_LABEL[role]}) – tabs: ${tabs.map(accessLabel).join(', ')}.`);
    return getUser(db, id);
  });
}

export function updateUser(db: Db, id: number, body: any): StaffUser {
  const old = getUser(db, id);
  const name = body?.name !== undefined ? cleanName(body.name) : old.name;
  const username = body?.username !== undefined ? cleanUsername(body.username) : old.username;
  const role = body?.role !== undefined ? cleanRole(body.role) : old.role;
  const tabs = body?.tabs !== undefined ? cleanTabs(body.tabs) : old.tabs;
  const active = body?.active !== undefined ? !!body.active : old.active;
  const password = body?.password ? cleanPassword(body.password) : null;
  return withTx(db, () => {
    if (username.toLowerCase() !== old.username.toLowerCase() && db.prepare(`SELECT 1 FROM app_users WHERE username = ? AND id <> ?`).get(username, id)) {
      throw new AppError(409, 'USERNAME_TAKEN', `The username “${username}” is already used. Choose another.`);
    }
    db.prepare(`UPDATE app_users SET name = ?, username = ?, role = ?, tabs = ?, active = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(name, username, role, JSON.stringify(tabs), active ? 1 : 0, id);
    if (password) {
      const salt = randomBytes(16).toString('hex');
      db.prepare(`UPDATE app_users SET password_salt = ?, password_hash = ? WHERE id = ?`).run(salt, hash(password, salt), id);
    }
    // a new password, a new username or a turned-off login signs the employee out everywhere
    if (password || !active || username !== old.username) db.prepare(`DELETE FROM user_sessions WHERE user_id = ?`).run(id);
    const changes: string[] = [];
    if (name !== old.name) changes.push(`name → ${name}`);
    if (username !== old.username) changes.push(`username → ${username}`);
    if (role !== old.role) changes.push(`role → ${ROLE_LABEL[role]}`);
    if (tabs.join() !== old.tabs.join()) changes.push(`tabs → ${tabs.map(accessLabel).join(', ')}`);
    if (active !== old.active) changes.push(active ? 'turned on' : 'turned off');
    if (password) changes.push('new password set');
    logAudit(db, 'MASTERS', 'UPDATE_USER', 'app_user', id, `Login “${username}” (${name}) changed: ${changes.join('; ') || 'no change'}.`);
    return getUser(db, id);
  });
}

export function deleteUser(db: Db, id: number) {
  const u = getUser(db, id);
  withTx(db, () => {
    db.prepare(`DELETE FROM user_sessions WHERE user_id = ?`).run(id);
    db.prepare(`DELETE FROM app_users WHERE id = ?`).run(id);
    logAudit(db, 'MASTERS', 'DELETE_USER', 'app_user', id, `Login “${u.username}” (${u.name}) deleted.`);
  });
  return { deleted: u.username };
}

// ---- Employee sign-in ----
const tries = new Map<string, { count: number; lockedUntil: number }>();

export function userLogin(db: Db, body: any) {
  const username = String(body?.username ?? '').trim();
  const password = String(body?.password ?? '');
  if (!username || !password) throw new AppError(400, 'LOGIN_REQUIRED', 'Enter your username and password.');
  const key = username.toLowerCase();
  const t = tries.get(key) ?? { count: 0, lockedUntil: 0 };
  if (Date.now() < t.lockedUntil) {
    const mins = Math.ceil((t.lockedUntil - Date.now()) / 60000);
    throw new AppError(429, 'LOCKED', `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  const r = db.prepare(`SELECT * FROM app_users WHERE username = ?`).get(username) as any;
  const ok = !!r && timingSafeEqual(Buffer.from(hash(password, r.password_salt), 'hex'), Buffer.from(r.password_hash, 'hex'));
  if (!ok) {
    t.count += 1;
    if (t.count >= MAX_TRIES) { t.count = 0; t.lockedUntil = Date.now() + LOCK_MINUTES * 60000; tries.set(key, t); throw new AppError(429, 'LOCKED', `Wrong password ${MAX_TRIES} times. This login is locked for ${LOCK_MINUTES} minutes.`); }
    tries.set(key, t);
    throw new AppError(401, 'WRONG_LOGIN', 'Wrong username or password.');
  }
  tries.delete(key);
  if (!r.active) throw new AppError(403, 'LOGIN_OFF', 'This login is turned off. Ask the Owner or Admin.');
  const token = randomBytes(24).toString('hex');
  db.prepare(`DELETE FROM user_sessions WHERE expires_at <= datetime('now')`).run();
  db.prepare(`INSERT INTO user_sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', ?))`).run(token, r.id, `+${SESSION_HOURS} hours`);
  db.prepare(`UPDATE app_users SET last_login_at = datetime('now') WHERE id = ?`).run(r.id);
  return { token, hours: SESSION_HOURS, user: getUser(db, r.id) };
}

export function userLogout(db: Db, token: string) {
  if (token) db.prepare(`DELETE FROM user_sessions WHERE token = ?`).run(token);
}

/** The signed-in employee for this token (fresh from the database, so changed tabs apply at once), or null. */
export function userSession(db: Db, token: string): StaffUser | null {
  if (!token || !/^[0-9a-f]{48}$/.test(token)) return null;
  const r = db.prepare(
    `SELECT u.id, u.name, u.username, u.role, u.tabs, u.active, u.created_by, u.created_at, u.updated_at, u.last_login_at
     FROM user_sessions s JOIN app_users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > datetime('now')`,
  ).get(token) as any;
  return r && r.active ? toUser(r) : null;
}
