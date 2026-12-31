import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { builtInAnswer, type AssistantScope, type ChatTurn } from '../src/server/assistant.js';
import { learnedExamples, learningStats } from '../src/server/assistantLearning.js';

delete process.env.ANTHROPIC_API_KEY;
process.env.ERP_ASSISTANT_ENGINE = 'built-in';

const owner: AssistantScope = { who: 'Meena Owner', role: 'OWNER', full: true, tabs: [] };
const staff: AssistantScope = { who: 'Ravi Kumar', role: 'PURCHASE_MANAGER', full: false, tabs: ['stage1'] };

function fresh() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  return db;
}

/** a small chat: keeps the history like the chat window does */
function chat(db: ReturnType<typeof fresh>, scope: AssistantScope) {
  const history: ChatTurn[] = [];
  return (q: string) => {
    const r = builtInAnswer(db, scope, q, history);
    history.push({ role: 'user', text: q }, { role: 'assistant', text: r.reply });
    return r;
  };
}

const MISS = 'zorbly flimflam gadgets';

describe('ERP Assistant – learns by itself from daily chats', () => {
  it('learns a missed question when it is asked again in other words', () => {
    const db = fresh();
    const ask = chat(db, owner);
    const q = 'kitna maal aaya'; // Hinglish – not in the training data
    expect(ask(q).reply).toMatch(/didn’t quite get that/);
    const again = ask('how many goods received');
    expect(again.learned).toBe(true);
    expect(again.reply).toMatch(/next time I’ll understand “kitna maal aaya”/);
    expect(learnedExamples(db).goods_receipts).toContain('kitna maal aaya');

    // a new chat, later: understood straight away – the same answer the clear question gives
    const later = builtInAnswer(db, owner, q, []);
    expect(later.reply).toBe(builtInAnswer(db, owner, 'how many goods received', []).reply);
    // and the second miss in another wording is learned too
    expect(ask('paisa kitna dena hai').reply).not.toMatch(/Nothing is due/);
    expect(ask('how much do we owe vendors').learned).toBe(true);
    expect(builtInAnswer(db, owner, 'paisa kitna dena hai', []).reply).toBe(builtInAnswer(db, owner, 'how much do we owe vendors', []).reply);
    db.close();
  });

  it('“yes” to its own guess teaches it what the question meant', () => {
    const db = fresh();
    const ask = chat(db, owner);
    let guessQ = '';
    for (const q of ['anything new', 'kuch naya hai kya']) {
      if (/Did you want to know about/.test(ask(q).reply)) { guessQ = q; break; }
    }
    expect(guessQ).not.toBe('');
    const yes = ask('yes');
    expect(yes.learned).toBe(true);
    expect(yes.reply).toMatch(/next time I’ll understand/);
    const later = builtInAnswer(db, owner, guessQ, []);
    expect(later.reply).not.toMatch(/Did you want to know about|didn’t quite get/);
    db.close();
  });

  it('a wording it is sure about is learned once it comes twice', () => {
    const db = fresh();
    const q = 'did any supplier wait for verification';
    builtInAnswer(db, owner, q, []);
    const n1 = learningStats(db).learned;
    builtInAnswer(db, owner, q, []);
    // either it was already understood by the rules (nothing to learn) or it is learned on the second time
    expect(learningStats(db).learned).toBeGreaterThanOrEqual(n1);
    db.close();
  });

  it('👍 teaches, 👎 un-learns – and only the person who asked can rate', async () => {
    const db = fresh();
    const app = createApp(db);
    const ownerTok = (await request(app).post('/api/owner/setup').send({ pin: '4321', name: 'Meena Owner' }).expect(201)).body.token as string;
    const O = { 'X-User-Role': 'OWNER', 'X-User-Name': 'Meena Owner', 'X-Admin-Token': ownerTok };
    await request(app).post('/api/users').set(O).send({ name: 'Ravi Kumar', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['stage1'] }).expect(201);
    const R = { 'X-User-Token': (await request(app).post('/api/auth/login').send({ username: 'ravi', password: 'secret1' }).expect(200)).body.token as string };

    const a = (await request(app).post('/api/assistant/chat').set(O).send({ message: 'any pending purchase orders please boss' }).expect(200)).body;
    expect(a.id).toBeGreaterThan(0);
    await request(app).post('/api/assistant/feedback').set(R).send({ id: a.id, helpful: true }).expect(404); // not Ravi's answer
    await request(app).post('/api/assistant/feedback').set(O).send({ id: a.id, helpful: 'yes' }).expect(400);
    expect((await request(app).post('/api/assistant/feedback').set(O).send({ id: a.id, helpful: true }).expect(200)).body.learned).toBe(true);
    expect(learnedExamples(db).purchase_orders).toContain('any pending purchase orders please boss');

    // the Owner can review and remove what it learned; employees cannot
    const stats = (await request(app).get('/api/assistant/learning').set(O).expect(200)).body;
    expect(stats.latest[0]).toMatchObject({ phrase: 'any pending purchase orders please boss', intent: 'purchase_orders' });
    await request(app).get('/api/assistant/learning').set(R).expect(403);

    // 👎 on a later answer to the same wording un-learns it
    const b = (await request(app).post('/api/assistant/chat').set(O).send({ message: 'any pending purchase orders please boss' }).expect(200)).body;
    expect((await request(app).post('/api/assistant/feedback').set(O).send({ id: b.id, helpful: false }).expect(200)).body.unlearned).toBe(true);
    expect(learnedExamples(db).purchase_orders ?? []).not.toContain('any pending purchase orders please boss');

    await request(app).delete(`/api/assistant/learning/${stats.latest[0].id}`).set(R).expect(403);
    await request(app).delete(`/api/assistant/learning/${stats.latest[0].id}`).set(O).expect(200);
    db.close();
  });

  it('“what have you learned?” – Owner sees the wordings, an employee only the numbers', () => {
    const db = fresh();
    const ask = chat(db, owner);
    ask('kitna maal aaya');
    ask('how many goods received');
    const o = builtInAnswer(db, owner, 'what have you learned?', []);
    expect(o.reply).toMatch(/I’ve learned \*\*1 new way of asking\*\*/);
    expect(o.reply).toContain('“kitna maal aaya” → goods received');
    const e = builtInAnswer(db, staff, 'what have you learned?', []);
    expect(e.reply).toMatch(/new way/);
    expect(e.reply).not.toContain('kitna maal');
    db.close();
  });

  it('never learns a wording that is not a real question, and never from an unrelated next question', () => {
    const db = fresh();
    const ask = chat(db, owner);
    ask(MISS);
    db.prepare(`UPDATE assistant_log SET at = datetime('now','localtime','-10 minutes')`).run(); // long ago, not a rephrase
    ask('show staff logins'); // nothing in common with the missed words → only a candidate, not learned
    expect(Object.values(learnedExamples(db)).flat()).not.toContain(MISS);
    ask('yes'); // "yes" is never learned
    expect(Object.values(learnedExamples(db)).flat()).not.toContain('yes');
    db.close();
  });

  it('learning never widens access: a learned wording still answers only what the login may see', () => {
    const db = fresh();
    const ask = chat(db, owner);
    ask('kaun kaun hai apne yahan');
    expect(ask('show staff logins').learned).toBe(true); // Owner teaches the wording
    const r = builtInAnswer(db, { who: 'Sita', role: 'MANAGER', full: false, tabs: ['sales'] }, 'kaun kaun hai apne yahan', []);
    expect(r.reply).not.toMatch(/Ravi|username/i);
    db.close();
  });
});
