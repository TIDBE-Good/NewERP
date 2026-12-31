import type { Db } from './db.js';

/**
 * Self-learning for the ERP Assistant – plain script, no AI service, no downloaded model, free.
 *
 * Every chat answered by the built-in engine is written to `assistant_log`. From those everyday conversations the
 * assistant teaches itself new ways of asking, kept in `assistant_memory`:
 *
 *  - rephrase   – it missed a question (or got a 👎), the person asked again in other words and this time it understood
 *                 → the first wording is learned with the meaning of the second.
 *  - confirmed  – it asked “Did you want to know about X?” and the person said yes → learned at once.
 *  - feedback   – 👍 on an answer → that wording is learned at once; 👎 → that wording is un-learned for that meaning.
 *  - self       – it was very sure of the meaning on its own → kept as a candidate and learned once asked twice.
 *
 * Learned wordings are added to the training sentences and the model retrains itself immediately (milliseconds).
 * An exact wording it has learned is recognised directly – even where the fixed word rules would read it differently.
 * Only the wording and its meaning are learned, never any answer data, so access limits stay exactly as they are.
 */

export type LearnSource = 'rephrase' | 'confirmed' | 'feedback' | 'self';
export type Outcome = 'data' | 'howto' | 'chat' | 'followup' | 'unsure' | 'miss' | 'learning';
export interface Asker { who: string; role: string }
export interface LoggedTurn { id: number; at: string; secondsAgo: number; question: string; phrase: string; intent: string | null; outcome: Outcome; guesses: string[]; feedback: number | null }

const STRONG: LearnSource[] = ['rephrase', 'confirmed', 'feedback'];
const MAX_MEMORY = 5000;
const MAX_LOG = 20000;
const ready = new WeakSet<Db>();
const versions = new WeakMap<Db, number>();

function ensure(db: Db) {
  if (ready.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phrase TEXT NOT NULL UNIQUE,
      intent TEXT NOT NULL,
      source TEXT NOT NULL,
      hits INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 0,
      rejected TEXT NOT NULL DEFAULT '',
      sample TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS assistant_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      who TEXT NOT NULL,
      role TEXT NOT NULL,
      question TEXT NOT NULL,
      phrase TEXT NOT NULL,
      intent TEXT,
      outcome TEXT NOT NULL,
      guesses TEXT NOT NULL DEFAULT '',
      feedback INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_log_who ON assistant_log(who, role, id);
  `);
  ready.add(db);
}

/** The form a wording is stored and matched in: lower case, letters/digits only, single spaces */
export const phraseOf = (text: string) => text.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

/** Changes whenever the set of learned wordings changes – the model retrains when it moves */
export const learnedVersion = (db: Db) => versions.get(db) ?? 0;
const bump = (db: Db) => versions.set(db, learnedVersion(db) + 1);

/** Learned wordings with the clear question they were taught with (answered the same way) */
export function learnedRows(db: Db): Array<{ phrase: string; intent: string; sample: string }> {
  ensure(db);
  return db.prepare(`SELECT phrase, intent, sample FROM assistant_memory WHERE active = 1 ORDER BY id`).all() as any[];
}

/** All learned (active) wordings by meaning */
export function learnedExamples(db: Db): Record<string, string[]> {
  ensure(db);
  const out: Record<string, string[]> = {};
  for (const r of db.prepare(`SELECT phrase, intent FROM assistant_memory WHERE active = 1 ORDER BY id`).all() as any[]) (out[r.intent] ??= []).push(r.phrase);
  return out;
}

/**
 * Learn that `text` means `intent`. Strong sources are learned at once; "self" waits until the same wording comes twice.
 * A wording someone marked 👎 for a meaning is never re-learned for it by the assistant on its own.
 * Returns true when the learned set changed.
 */
export function remember(db: Db, text: string, intent: string, source: LearnSource, sample = ''): boolean {
  ensure(db);
  const phrase = phraseOf(text);
  if (phrase.split(' ').length < 2 || phrase.length < 5 || !intent) return false;
  const strong = STRONG.includes(source);
  const row = db.prepare(`SELECT * FROM assistant_memory WHERE phrase = ?`).get(phrase) as any;
  if (!row) {
    db.prepare(`INSERT INTO assistant_memory (phrase, intent, source, hits, active, sample) VALUES (?, ?, ?, 1, ?, ?)`).run(phrase, intent, source, strong ? 1 : 0, sample.slice(0, 300));
    const n = Number((db.prepare(`SELECT COUNT(*) c FROM assistant_memory`).get() as any).c);
    if (n > MAX_MEMORY) db.prepare(`DELETE FROM assistant_memory WHERE id IN (SELECT id FROM assistant_memory WHERE active = 0 ORDER BY updated_at LIMIT ?)`).run(n - MAX_MEMORY);
    if (strong) bump(db);
    return strong;
  }
  const rejected = String(row.rejected).split(',').filter(Boolean);
  if (rejected.includes(intent) && source !== 'feedback') return false;
  if (row.intent === intent) {
    const active = row.active || strong || row.hits + 1 >= 2 ? 1 : 0;
    db.prepare(`UPDATE assistant_memory SET hits = hits + 1, active = ?, source = CASE WHEN ? THEN ? ELSE source END, rejected = ?, sample = CASE WHEN ? <> '' THEN ? ELSE sample END, updated_at = datetime('now','localtime') WHERE id = ?`)
      .run(active, strong ? 1 : 0, source, rejected.filter((r) => r !== intent).join(','), sample, sample.slice(0, 300), row.id);
    if (active !== row.active) { bump(db); return true; }
    return false;
  }
  if (!strong) return false; // a guess never overrides what was taught
  db.prepare(`UPDATE assistant_memory SET intent = ?, source = ?, hits = 1, active = 1, rejected = ?, sample = ?, updated_at = datetime('now','localtime') WHERE id = ?`)
    .run(intent, source, rejected.filter((r) => r !== intent).join(','), sample.slice(0, 300), row.id);
  bump(db);
  return true;
}

/** Un-learn: this wording does NOT mean `intent` */
export function unlearn(db: Db, text: string, intent: string | null): boolean {
  ensure(db);
  const phrase = phraseOf(text);
  if (!phrase) return false;
  const row = db.prepare(`SELECT * FROM assistant_memory WHERE phrase = ?`).get(phrase) as any;
  if (!row) {
    if (intent) db.prepare(`INSERT INTO assistant_memory (phrase, intent, source, hits, active, rejected) VALUES (?, ?, 'feedback', 0, 0, ?)`).run(phrase, intent, intent);
    return false;
  }
  const rejected = [...new Set([...String(row.rejected).split(',').filter(Boolean), ...(intent ? [intent] : [])])].join(',');
  const changed = !!row.active && (!intent || row.intent === intent);
  db.prepare(`UPDATE assistant_memory SET active = CASE WHEN ? THEN 0 ELSE active END, rejected = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(changed ? 1 : 0, rejected, row.id);
  if (changed) bump(db);
  return changed;
}

/** Remove one learned wording completely (Owner / Admin) */
export function forgetLearned(db: Db, id: number): boolean {
  ensure(db);
  const r = db.prepare(`DELETE FROM assistant_memory WHERE id = ?`).run(id);
  if (Number(r.changes)) { bump(db); return true; }
  return false;
}

/** Write one answered question to the log; returns its id (used for 👍 / 👎) */
export function logTurn(db: Db, by: Asker, question: string, t: { intent: string | null; outcome: Outcome; guesses?: string[] }): number {
  ensure(db);
  const r = db.prepare(`INSERT INTO assistant_log (who, role, question, phrase, intent, outcome, guesses) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(by.who, by.role, question.slice(0, 1000), phraseOf(question), t.intent, t.outcome, (t.guesses ?? []).join(','));
  const id = Number(r.lastInsertRowid);
  if (id % 500 === 0) db.prepare(`DELETE FROM assistant_log WHERE id <= ?`).run(id - MAX_LOG);
  return id;
}

const toTurn = (r: any): LoggedTurn => ({ id: r.id, at: r.at, secondsAgo: Math.max(0, Math.round(Number(r.ago) || 0)), question: r.question, phrase: r.phrase, intent: r.intent ?? null, outcome: r.outcome, guesses: String(r.guesses || '').split(',').filter(Boolean), feedback: r.feedback ?? null });

/** This person's previous question in the last 15 minutes (the conversation the new message belongs to) */
export function lastTurn(db: Db, by: Asker): LoggedTurn | null {
  ensure(db);
  const r = db.prepare(`SELECT *, (julianday('now','localtime') - julianday(at)) * 86400 AS ago FROM assistant_log WHERE who = ? AND role = ? AND at >= datetime('now','localtime','-15 minutes') ORDER BY id DESC LIMIT 1`).get(by.who, by.role);
  return r ? toTurn(r) : null;
}

/** 👍 / 👎 on an answer – only the person who asked may rate it */
export function rateTurn(db: Db, by: Asker, id: number, helpful: boolean): { learned: boolean; unlearned: boolean } | null {
  ensure(db);
  const r = db.prepare(`SELECT * FROM assistant_log WHERE id = ? AND who = ? AND role = ?`).get(id, by.who, by.role) as any;
  if (!r) return null;
  db.prepare(`UPDATE assistant_log SET feedback = ? WHERE id = ?`).run(helpful ? 1 : -1, id);
  const t = toTurn(r);
  const teachable = t.intent && ['data', 'howto', 'chat'].includes(t.outcome);
  if (helpful) return { learned: teachable ? remember(db, t.question, t.intent!, 'feedback') : false, unlearned: false };
  return { learned: false, unlearned: teachable ? unlearn(db, t.question, t.intent) : false };
}

/** What the assistant has learned so far (for "what have you learned?" and the Owner's review) */
export function learningStats(db: Db) {
  ensure(db);
  const c = (sql: string) => Number((db.prepare(sql).get() as any)?.c ?? 0);
  return {
    learned: c(`SELECT COUNT(*) c FROM assistant_memory WHERE active = 1`),
    candidates: c(`SELECT COUNT(*) c FROM assistant_memory WHERE active = 0 AND hits > 0`),
    conversations: c(`SELECT COUNT(*) c FROM assistant_log`),
    today: c(`SELECT COUNT(*) c FROM assistant_memory WHERE active = 1 AND date(updated_at) = date('now','localtime')`),
    latest: db.prepare(`SELECT id, phrase, intent, source, hits, updated_at FROM assistant_memory WHERE active = 1 ORDER BY updated_at DESC, id DESC LIMIT 50`).all() as Array<{ id: number; phrase: string; intent: string; source: string; hits: number; updated_at: string }>,
    not_understood: db.prepare(`SELECT question, COUNT(*) times FROM assistant_log WHERE outcome IN ('miss','unsure') AND at >= datetime('now','localtime','-30 days') GROUP BY phrase ORDER BY times DESC, MAX(id) DESC LIMIT 20`).all() as Array<{ question: string; times: number }>,
  };
}
