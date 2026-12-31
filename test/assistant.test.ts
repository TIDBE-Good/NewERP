import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { askAssistant, builtInAnswer, fixSpelling, periodRange, resetLocalModelCache, runTool, toolsFor, type AssistantScope } from '../src/server/assistant.js';

// Tests always use the free built-in engine (never call a paid AI service)
delete process.env.ANTHROPIC_API_KEY;
process.env.ERP_ASSISTANT_ENGINE = 'built-in'; // and never a local AI that happens to run on this PC

async function setup() {
  const db = createDatabase(':memory:');
  seedDemoData(db);
  const app = createApp(db);
  const owner = (await request(app).post('/api/owner/setup').send({ pin: '4321', name: 'Meena Owner' }).expect(201)).body.token as string;
  const O = { 'X-User-Role': 'OWNER', 'X-User-Name': 'Meena Owner', 'X-Admin-Token': owner };
  await request(app).post('/api/users').set(O).send({ name: 'Ravi Kumar', username: 'ravi', password: 'secret1', role: 'PURCHASE_MANAGER', tabs: ['sales'] }).expect(201);
  const ravi = (await request(app).post('/api/auth/login').send({ username: 'ravi', password: 'secret1' }).expect(200)).body.token as string;
  const R = { 'X-User-Token': ravi };
  const ask = (h: Record<string, string>, message: string) => request(app).post('/api/assistant/chat').set(h).send({ message });
  return { db, app, O, R, ask };
}

const owner: AssistantScope = { who: 'Meena Owner', role: 'OWNER', full: true, tabs: [] };
const salesOnly: AssistantScope = { who: 'Ravi Kumar', role: 'PURCHASE_MANAGER', full: false, tabs: ['sales'] };

describe('ERP Assistant – answers only from what the person may see', () => {
  it('needs a sign-in', async () => {
    const { db, app } = await setup();
    await request(app).get('/api/assistant/info').expect(401);
    await request(app).post('/api/assistant/chat').send({ message: 'sales today' }).expect(401);
    db.close();
  });

  it('Owner gets everything, including staff logins', async () => {
    const { db, app, O, ask } = await setup();
    const info = (await request(app).get('/api/assistant/info').set(O).expect(200)).body;
    expect(info).toMatchObject({ who: 'Meena Owner', role: 'OWNER', full: true, engine: 'built-in' });
    expect(info.areas).toEqual(expect.arrayContaining(['Buying', 'Sales', 'Stock control', 'Staff logins']));

    const staff = (await ask(O, 'show staff logins').expect(200)).body;
    expect(staff.reply).toContain('Ravi Kumar');
    expect(staff.reply).toContain('Sales');
    expect((await ask(O, 'which items are low on stock?').expect(200)).body.reply).toMatch(/reorder level/);
    expect((await ask(O, 'how much do we owe vendors').expect(200)).body.reply).toMatch(/owe vendors|Nothing is due/);
    expect((await ask(O, 'open purchase orders').expect(200)).body.reply).toMatch(/purchase order/i);
    expect((await ask(O, 'vendors waiting for verification').expect(200)).body.reply).toMatch(/waiting for verification|All \d+ vendors are verified/);
    db.close();
  });

  it('an employee only gets their own tabs', async () => {
    const { db, app, R, ask } = await setup();
    const info = (await request(app).get('/api/assistant/info').set(R).expect(200)).body;
    expect(info).toMatchObject({ who: 'Ravi Kumar', full: false });
    expect(info.areas).toEqual(['Sales', 'Your own activity']);
    expect(info.suggestions).not.toContain('Show staff logins');

    const sales = (await ask(R, 'sales this month').expect(200)).body.reply;
    expect(sales).toMatch(/No sales this month|This month we sold/);

    for (const q of ['show staff logins', 'how much do we owe vendors', 'stock of cement', 'GST report']) {
      const r = (await ask(R, q).expect(200)).body.reply as string;
      expect(r).toContain('our login doesn’t include');
      expect(r).not.toContain('Ravi Kumar (@ravi)');
    }
    db.close();
  });

  it('the data tools themselves refuse areas outside the login (also for Claude AI)', async () => {
    const { db } = await setup();
    expect(toolsFor(salesOnly).map((t) => t.name).sort()).toEqual(['activity', 'sales']);
    expect(toolsFor(owner).length).toBeGreaterThan(8);
    expect(runTool(db, salesOnly, 'stock')).toMatchObject({ error: expect.stringContaining('No access') });
    expect(runTool(db, salesOnly, 'staff_logins')).toMatchObject({ error: expect.stringContaining('No access') });
    // an employee's activity is always their own, whatever name is asked for
    expect(runTool(db, salesOnly, 'activity', { person: 'Meena Owner', period: 'all' })).toMatchObject({ person: 'Ravi Kumar' });
    expect(runTool(db, owner, 'activity', { period: 'all' })).toMatchObject({ person: null });
    db.close();
  });

  it('greets and explains what it can do', async () => {
    const { db } = await setup();
    const r = builtInAnswer(db, salesOnly, 'hello');
    expect(r.reply).toMatch(/^Good (morning|afternoon|evening), Ravi!/);
    const help = builtInAnswer(db, salesOnly, 'what can you do').reply;
    expect(help).toContain('Sales');
    expect(help).not.toContain('Staff logins');
    db.close();
  });

  it('understands time periods (financial year from April)', () => {
    const now = new Date(2027, 1, 10); // 10 Feb 2027
    expect(periodRange('today', now)).toEqual(['2027-02-10', '2027-02-10']);
    expect(periodRange('last_month', now)).toEqual(['2027-01-01', '2027-01-31']);
    expect(periodRange('this_year', now)).toEqual(['2026-04-01', '2027-02-10']);
    expect(periodRange('this_week', now)).toEqual(['2027-02-08', '2027-02-10']);
  });
});

describe('ERP Assistant – talks like a person', () => {
  it('fixes small spelling mistakes', () => {
    expect(fixSpelling('is there anu pendings in purchse ordr')).toBe('is there any pending in purchase order');
    expect(fixSpelling('which vendr sent damagd goods')).toBe('which vendor sent damaged goods');
    expect(fixSpelling('bharat steel')).toBe('bharat steel'); // names are left alone
  });

  it('answers yes / no questions with Yes or No first', async () => {
    const { db } = await setup();
    const r = builtInAnswer(db, owner, 'is there anu pendings in purchase order ??').reply;
    expect(r).toMatch(/^(Yes – \*\*\d+ purchase orders?\*\* (is|are) still pending|No – )/);
    db.close();
  });

  it('a damaged-goods question is answered about damage and credit notes, not with the vendor list', async () => {
    const { db } = await setup();
    const r = builtInAnswer(db, owner, 'Which vendor has given us the damaged products and which we did in credit note').reply;
    expect(r).toMatch(/damaged or short goods/);
    expect(r).toMatch(/credit note/);
    expect(r).not.toMatch(/VEND-\d+/);
    // an employee without Buying cannot see it
    expect(builtInAnswer(db, salesOnly, 'which vendor sent damaged goods').reply).toContain('login doesn’t include');
    db.close();
  });
});

describe('ERP Assistant – free local AI (Ollama) when it runs on this PC', () => {
  afterEach(() => { vi.unstubAllGlobals(); process.env.ERP_ASSISTANT_ENGINE = 'built-in'; resetLocalModelCache(); });

  it('uses the local model with only the allowed tools, and falls back to built-in if it fails', async () => {
    const { db } = await setup();
    delete process.env.ERP_ASSISTANT_ENGINE;
    resetLocalModelCache();
    const sent: any[] = [];
    let chat = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'nomic-embed-text' }, { name: 'qwen2.5:7b' }] }));
      const body = JSON.parse(init.body); sent.push(body); chat++;
      if (chat === 1) return new Response(JSON.stringify({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'stock', arguments: {} } }, { function: { name: 'sales', arguments: { period: 'today' } } }] } }));
      return new Response(JSON.stringify({ message: { role: 'assistant', content: 'Yes, you sold nothing today.' } }));
    }));
    const r = await askAssistant(db, salesOnly, 'any sales today?');
    expect(r).toMatchObject({ engine: 'local-ai', reply: 'Yes, you sold nothing today.' });
    expect(sent[0].model).toBe('qwen2.5:7b');
    expect(sent[0].tools.map((t: any) => t.function.name).sort()).toEqual(['activity', 'sales']);
    const toolMsgs = sent[1].messages.filter((m: any) => m.role === 'tool');
    expect(JSON.parse(toolMsgs[0].content).error).toContain('No access'); // stock refused for a Sales-only login
    expect(JSON.parse(toolMsgs[1].content)).toHaveProperty('invoices');

    // local AI breaks → the built-in engine still answers
    resetLocalModelCache();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/api/tags')
      ? new Response(JSON.stringify({ models: [{ name: 'llama3.1' }] }))
      : new Response('boom', { status: 500 }))));
    const fb = await askAssistant(db, salesOnly, 'sales this month');
    expect(fb.engine).toBe('built-in');
    db.close();
  });
});

describe('ERP Assistant – trained model and conversation memory', () => {
  const talk = (db: any, scope: AssistantScope, lines: string[]) => {
    const h: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    return lines.map((q) => { const r = builtInAnswer(db, scope, q, h).reply; h.push({ role: 'user', text: q }, { role: 'assistant', text: r }); return r; });
  };

  it('understands misspelt approval questions and "that is what I asked"', async () => {
    const { db } = await setup();
    const [a1, a2] = talk(db, owner, ['Did any was in wating to apporval', 'that’s what i already asked u']);
    expect(a1).toMatch(/waiting for approval/);
    expect(a2).toMatch(/^Sorry about that/);
    expect(a2).toContain('Did any was in wating to apporval');
    expect(a2).toMatch(/waiting for approval/);
    db.close();
  });

  it('small talk feels natural', async () => {
    const { db } = await setup();
    expect(builtInAnswer(db, owner, 'hello').reply).toMatch(/^Good (morning|afternoon|evening), Meena! 👋/);
    expect(builtInAnswer(db, owner, 'how are you').reply).toMatch(/great|good/i);
    expect(builtInAnswer(db, owner, 'thanks a lot').reply).toMatch(/welcome|help|Anytime/);
    expect(builtInAnswer(db, owner, 'who are you').reply).toContain('ERP Assistant');
    expect(builtInAnswer(db, owner, 'ok').reply).toMatch(/Anything else|Let me know/);
    db.close();
  });

  it('remembers the topic for follow-ups', async () => {
    const { db } = await setup();
    const [, b, c] = talk(db, owner, ['sales this month', 'and last month?', 'what about this year']);
    expect(b).toMatch(/last month/); expect(b).toMatch(/sales|sold/i);
    expect(c).toMatch(/financial year/); expect(c).toMatch(/sales|sold/i);
    db.close();
  });

  it('answers how-to questions about the app', async () => {
    const { db } = await setup();
    expect(builtInAnswer(db, owner, 'how do i create a purchase order').reply).toContain('Issue PO');
    expect(builtInAnswer(db, owner, 'how can I pay a supplier').reply).toContain('Supplier Ledger');
    expect(builtInAnswer(db, owner, 'where do i add staff login').reply).toContain('Settings › Staff logins');
    db.close();
  });

  it('finds names said anywhere in the question', async () => {
    const { db } = await setup();
    expect(builtInAnswer(db, owner, 'can you check whether we have bearings').reply).toMatch(/Bearing/);
    db.close();
  });

  it('never leaks through the conversation: follow-ups keep the access limits', async () => {
    const { db } = await setup();
    const [, b] = talk(db, salesOnly, ['how much do we owe vendors', 'that’s what i asked']);
    expect(b).toContain('login doesn’t include');
    db.close();
  });
});
