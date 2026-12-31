import fs from 'node:fs';
import path from 'node:path';

/**
 * WhatsApp linking – every person links their OWN WhatsApp by scanning a QR code
 * (WhatsApp › Linked devices › Link a device), the same way WhatsApp Web works. Uses Baileys.
 *
 * One session per person: an employee login ("user-<id>"), the Owner ("owner") or the Admin ("admin").
 * The link is kept in data/whatsapp/<key>/ so it survives a server restart.
 * Baileys is loaded only when someone connects, so the rest of the app (and the tests) never pay for it.
 */
export type WaState = 'disconnected' | 'starting' | 'qr' | 'connected';
export type WaStatus = {
  state: WaState;
  qr: string | null;          // QR picture (data URL) while waiting for the scan
  number: string | null;      // linked phone number, e.g. +91 98765 43210
  name: string | null;        // WhatsApp profile name
  connected_at: string | null;
  error: string | null;       // last problem, in plain words
};

type Session = {
  key: string;
  state: WaState;
  qr: string | null;
  number: string | null;
  name: string | null;
  connectedAt: string | null;
  error: string | null;
  sock: any | null;
  stopping: boolean;
  retries: number;
  retryTimer: NodeJS.Timeout | null;
};

const sessions = new Map<string, Session>();
let root = path.join(process.cwd(), 'data', 'whatsapp');
/** Tests point this at a temporary folder. */
export function setWhatsAppFolder(dir: string) { root = dir; }

const safeKey = (key: string) => key.replace(/[^a-z0-9_-]/gi, '_');
const folderOf = (key: string) => path.join(root, safeKey(key));
const hasLink = (key: string) => {
  try { return !!JSON.parse(fs.readFileSync(path.join(folderOf(key), 'creds.json'), 'utf8'))?.registered; } catch { return false; }
};
const wipe = (key: string) => { try { fs.rmSync(folderOf(key), { recursive: true, force: true }); } catch { /* already gone */ } };

function sessionOf(key: string): Session {
  let s = sessions.get(key);
  if (!s) {
    s = { key, state: 'disconnected', qr: null, number: null, name: null, connectedAt: null, error: null, sock: null, stopping: false, retries: 0, retryTimer: null };
    sessions.set(key, s);
  }
  return s;
}

/** "919876543210:12@s.whatsapp.net" → "+91 98765 43210" */
export function phoneFromJid(jid?: string | null): string | null {
  const d = String(jid ?? '').split(/[:@]/)[0].replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return `+${d}`;
}

export function waStatus(key: string): WaStatus {
  const s = sessions.get(key);
  if (!s) {
    // Linked before a restart but not reconnected yet
    return { state: hasLink(key) ? 'starting' : 'disconnected', qr: null, number: null, name: null, connected_at: null, error: null };
  }
  return { state: s.state, qr: s.state === 'qr' ? s.qr : null, number: s.number, name: s.name, connected_at: s.connectedAt, error: s.error };
}

async function start(s: Session): Promise<void> {
  if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = null; }
  s.stopping = false;
  s.state = 'starting';
  s.qr = null;
  const [{ default: makeWASocket, useMultiFileAuthState, Browsers, DisconnectReason }, QRCode, { default: pino }] = await Promise.all([
    import('@whiskeysockets/baileys'),
    import('qrcode'),
    import('pino'),
  ]);
  fs.mkdirSync(folderOf(s.key), { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(folderOf(s.key));
  const sock = makeWASocket({
    auth: state,
    browser: Browsers.windows('ERP Suite'),
    logger: pino({ level: 'silent' }) as any,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  s.sock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u: any) => {
    if (s.sock !== sock) return; // an older socket that was replaced
    if (u.qr) {
      try {
        s.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 300, errorCorrectionLevel: 'M' });
        s.state = 'qr';
        s.error = null;
      } catch { s.error = 'Could not draw the QR code. Press Generate QR again.'; }
    }
    if (u.connection === 'open') {
      s.state = 'connected';
      s.qr = null;
      s.error = null;
      s.retries = 0;
      s.number = phoneFromJid(sock.user?.id);
      s.name = sock.user?.name || sock.user?.notify || sock.user?.verifiedName || null;
      s.connectedAt = new Date().toISOString();
    }
    if (u.connection === 'close') {
      const code = (u.lastDisconnect?.error as any)?.output?.statusCode as number | undefined;
      s.sock = null;
      s.qr = null;
      if (s.stopping) { s.state = 'disconnected'; return; }
      if (code === DisconnectReason.restartRequired) { void start(s).catch(() => fail(s, 'Could not finish linking. Press Generate QR again.')); return; } // normal right after the scan
      if (code === DisconnectReason.loggedOut) {
        wipe(s.key);
        s.number = null; s.name = null; s.connectedAt = null;
        return fail(s, 'This WhatsApp was unlinked (from the phone or WhatsApp). Press Generate QR to link it again.');
      }
      if (code === DisconnectReason.connectionReplaced) return fail(s, 'This WhatsApp link was opened somewhere else. Press Generate QR to link it here again.');
      if (!state.creds.registered) {
        wipe(s.key);
        return fail(s, 'The QR code expired before it was scanned. Press Generate QR to get a new one.');
      }
      // Linked, but the connection dropped (internet / WhatsApp restart) – try again by itself
      s.retries += 1;
      if (s.retries > 8) return fail(s, 'Lost the connection to WhatsApp. Check the internet and press Reconnect.');
      s.state = 'starting';
      s.error = 'Connection to WhatsApp dropped – reconnecting…';
      s.retryTimer = setTimeout(() => { void start(s).catch(() => fail(s, 'Could not reconnect. Press Reconnect.')); }, Math.min(30_000, 2_000 * 2 ** (s.retries - 1)));
    }
  });
}

function fail(s: Session, msg: string) {
  s.state = 'disconnected';
  s.qr = null;
  s.error = msg;
}

/** Start linking (shows a QR) – or reconnect a link that is already there. */
export async function waConnect(key: string): Promise<WaStatus> {
  const s = sessionOf(key);
  if (s.sock && s.state !== 'disconnected') return waStatus(key); // already on its way
  s.retries = 0;
  s.error = null;
  try { await start(s); } catch (e: any) { fail(s, `Could not start WhatsApp: ${e?.message ?? e}`); }
  return waStatus(key);
}

/** Unlink this person's WhatsApp (or stop a QR that is showing) and forget the link. */
export async function waLogout(key: string): Promise<WaStatus> {
  const s = sessionOf(key);
  s.stopping = true;
  if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = null; }
  const sock = s.sock;
  s.sock = null;
  if (sock) {
    try { if (s.state === 'connected') await sock.logout('Unlinked from ERP Suite'); } catch { /* phone may already have unlinked it */ }
    try { await sock.end(undefined); } catch { /* already closed */ }
  }
  wipe(key);
  Object.assign(s, { state: 'disconnected', qr: null, number: null, name: null, connectedAt: null, error: null, retries: 0 });
  return waStatus(key);
}

/** On server start: reconnect everyone who had linked their WhatsApp before. */
export function restoreWhatsAppLinks(): void {
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(root); } catch { return; }
  for (const key of dirs) {
    if (hasLink(key)) void waConnect(key);
    else wipe(key); // half-finished link (QR never scanned)
  }
}
