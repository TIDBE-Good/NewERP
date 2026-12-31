import type { Db } from './db.js';
import { actionLabel, lookup, sectionOf } from './reports.js';

/**
 * Notifications for the Owner and Admin portals: every action done by an EMPLOYEE
 * (Purchase Manager / Manager), newest first, from the activity log.
 * Deletes and cancellations are "alerts" – they also pop up until the Owner / Admin acknowledges them.
 * Owner and Admin each keep their own read / acknowledged position.
 */
export const EMPLOYEE_ROLES = ['PURCHASE_MANAGER', 'MANAGER'] as const;
export const isAlert = (action: string) => /^(DELETE|CANCEL)_/.test(action);
const ROLE_LABEL: Record<string, string> = { PURCHASE_MANAGER: 'Purchase Manager', MANAGER: 'Manager' };

export function migrateNotifications(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notification_state (
      role TEXT PRIMARY KEY,
      read_id INTEGER NOT NULL DEFAULT 0,
      ack_id INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_role ON audit_logs(done_role);
  `);
}

const stateOf = (db: Db, role: string) =>
  (db.prepare(`SELECT read_id, ack_id FROM notification_state WHERE role = ?`).get(role) as { read_id: number; ack_id: number } | undefined)
  ?? { read_id: 0, ack_id: 0 };

const roles = EMPLOYEE_ROLES.map(() => '?').join(', ');

export function listNotifications(db: Db, role: string, limit = 100) {
  const st = stateOf(db, role);
  const rows = db.prepare(
    `SELECT id, stage, action, entity_type, entity_id, summary, done_by, done_role, created_at,
            datetime(created_at, 'localtime') AS at
     FROM audit_logs WHERE done_role IN (${roles}) ORDER BY id DESC LIMIT ?`,
  ).all(...EMPLOYEE_ROLES, Math.min(Math.max(limit, 1), 500)) as any[];
  const items = rows.map((l) => {
    const alert = isAlert(l.action);
    // a deleted document can no longer be looked up – the summary keeps its number and details
    const ref = alert ? { reference: '', amount: null } : lookup(db, l.entity_type, l.entity_id);
    return {
      id: l.id,
      at: l.at,
      section: sectionOf(l.action, l.entity_type),
      action: l.action,
      label: actionLabel(l.action),
      reference: ref.reference,
      summary: l.summary,
      done_by: l.done_by ?? '',
      done_role: l.done_role,
      done_role_label: ROLE_LABEL[l.done_role] ?? l.done_role,
      alert,
      unread: l.id > st.read_id,
    };
  });
  const count = (where: string, after: number) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE done_role IN (${roles}) AND id > ? ${where}`).get(...EMPLOYEE_ROLES, after) as any).n as number;
  const alertWhere = `AND (action LIKE 'DELETE\\_%' ESCAPE '\\' OR action LIKE 'CANCEL\\_%' ESCAPE '\\')`;
  return {
    items,
    unread: count('', st.read_id),
    // deletes / cancellations not yet acknowledged → the popup
    alerts: items.filter((i) => i.alert && i.id > st.ack_id),
    alerts_pending: count(alertWhere, st.ack_id),
    last_id: rows[0]?.id ?? 0,
  };
}

function save(db: Db, role: string, patch: { read_id?: number; ack_id?: number }) {
  const st = stateOf(db, role);
  const read_id = Math.max(st.read_id, patch.read_id ?? 0);
  const ack_id = Math.max(st.ack_id, patch.ack_id ?? 0);
  db.prepare(`INSERT INTO notification_state (role, read_id, ack_id) VALUES (?, ?, ?)
              ON CONFLICT(role) DO UPDATE SET read_id = excluded.read_id, ack_id = excluded.ack_id`).run(role, read_id, ack_id);
}

/** Mark everything up to `upTo` (default: all) as read */
export function markRead(db: Db, role: string, upTo?: number) {
  const max = upTo ?? ((db.prepare(`SELECT MAX(id) AS m FROM audit_logs`).get() as any).m ?? 0);
  save(db, role, { read_id: max });
  return listNotifications(db, role);
}

/** Acknowledge the delete / cancel alerts up to `upTo` – the popup stops showing them (the bell keeps them) */
export function ackAlerts(db: Db, role: string, upTo?: number) {
  const max = upTo ?? ((db.prepare(`SELECT MAX(id) AS m FROM audit_logs`).get() as any).m ?? 0);
  save(db, role, { ack_id: max });
  return listNotifications(db, role);
}
