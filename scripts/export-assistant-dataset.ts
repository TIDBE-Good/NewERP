/**
 * Exports the ERP Assistant's knowledge base and example conversations to ./assistant-dataset/
 *   npm run export:assistant
 *
 * Answers are produced by the real built-in engine on a read-only COPY of data/erp.db (your real figures –
 * the live database is never changed). Use `npm run export:assistant -- --demo` for demo data only,
 * e.g. for a file you want to share outside the company.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase, seedDemoData } from '../src/server/db.js';
import { seedRawMaterialList } from '../src/server/rawMaterialList.js';
import { HOWTO, TRAINING } from '../src/server/assistantBrain.js';
import { learnedExamples } from '../src/server/assistantLearning.js';
import { assistantKnowledge, builtInAnswer, scopeAreas, suggestionsFor, type AssistantScope } from '../src/server/assistant.js';

const owner: AssistantScope = { who: 'Owner', role: 'OWNER', full: true, tabs: [] };
const buyer: AssistantScope = { who: 'Purchase Staff', role: 'PURCHASE_MANAGER', full: false, tabs: ['stage1', 'stage2'] };
const salesStaff: AssistantScope = { who: 'Sales Staff', role: 'MANAGER', full: false, tabs: ['sales'] };

const EXAMPLES: Array<{ topic: string; q: string; as?: AssistantScope }> = [
  { topic: 'greeting', q: 'hi' },
  { topic: 'greeting', q: 'what can you do?' },
  { topic: 'small talk', q: 'thank you' },
  { topic: 'purchase_orders', q: 'is there anu pendings in purchase order ??' },
  { topic: 'purchase_orders', q: 'any pending purchase orders?' },
  { topic: 'purchase_orders', q: 'which POs are late?' },
  { topic: 'purchase_orders', q: 'purchse ordr pending' },
  { topic: 'damage_and_returns', q: 'Which vendor has given us the damaged products and which we did in credit note' },
  { topic: 'damage_and_returns', q: 'which vendors sent damaged goods?' },
  { topic: 'damage_and_returns', q: 'show credit notes this month' },
  { topic: 'damage_and_returns', q: 'any short or rejected goods received?' },
  { topic: 'purchase_bills', q: 'how much do we owe vendors?' },
  { topic: 'purchase_bills', q: 'purchases this month' },
  { topic: 'purchase_bills', q: 'how much did we spend last month' },
  { topic: 'quotations', q: 'quotations waiting for approval' },
  { topic: 'quotations', q: 'show latest quotations' },
  { topic: 'vendors', q: 'vendors waiting for verification' },
  { topic: 'vendors', q: 'vendor named Bharat' },
  { topic: 'vendors', q: 'list all vendors' },
  { topic: 'goods_receipts', q: 'goods received this week' },
  { topic: 'goods_receipts', q: 'any bills pending for goods receipt?' },
  { topic: 'stock', q: 'which items are low on stock?' },
  { topic: 'stock', q: 'do we have stock of bearing' },
  { topic: 'stock', q: 'how much copper wire is available' },
  { topic: 'production', q: 'production this week' },
  { topic: 'production', q: 'what did we manufacture this month' },
  { topic: 'sales', q: 'sales this month' },
  { topic: 'sales', q: 'any sales today?' },
  { topic: 'sales', q: 'top customers this year' },
  { topic: 'business_report', q: 'GST this month' },
  { topic: 'business_report', q: 'compare purchases vs sales' },
  { topic: 'staff_logins', q: 'show staff logins' },
  { topic: 'activity', q: 'what happened today?' },
  { topic: 'summary', q: 'business summary' },
  { topic: 'not understood', q: 'banana' },
  { topic: 'approvals', q: 'Did any was in wating to apporval' },
  { topic: 'approvals', q: 'anything waiting for my approval?' },
  { topic: 'conversation', q: 'how are you' },
  { topic: 'conversation', q: 'who are you' },
  { topic: 'app guide', q: 'how do i create a purchase order' },
  { topic: 'app guide', q: 'how to return damaged goods to vendor' },
  { topic: 'app guide', q: 'how do i add a staff login' },
  { topic: 'stock', q: 'can you check whether we have bearings' },
  // employees: only their own tabs
  { topic: 'purchase_orders', q: 'any pending purchase orders?', as: buyer },
  { topic: 'access refused', q: 'sales this month', as: buyer },
  { topic: 'access refused', q: 'show staff logins', as: buyer },
  { topic: 'sales', q: 'sales this month', as: salesStaff },
  { topic: 'access refused', q: 'how much do we owe vendors?', as: salesStaff },
  { topic: 'access refused', q: 'which vendor sent damaged goods', as: salesStaff },
  { topic: 'activity', q: 'what did I do today?', as: salesStaff },
];

const roleName = (s: AssistantScope) => (s.full ? 'Owner (full access)' : `${s.role === 'MANAGER' ? 'Manager' : 'Purchase Manager'} with tabs: ${scopeAreas(s).join(', ')}`);
const system = (s: AssistantScope) =>
  `You are the ERP Assistant for a manufacturing company's ERP. The user is ${roleName(s)}. Answer only from ERP data this user may see, `
  + 'start with Yes / No for yes-no questions, be short and friendly, and refuse areas outside their access.';

const demo = process.argv.includes('--demo');
const live = path.resolve('data', 'erp.db');
let tmpDir: string | null = null;
let db;
if (!demo && fs.existsSync(live)) {
  // copy the database (and its recent-changes file) so the live one is never touched
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-assistant-export-'));
  for (const ext of ['', '-wal']) if (fs.existsSync(live + ext)) fs.copyFileSync(live + ext, path.join(tmpDir, 'erp.db' + ext));
  db = createDatabase(path.join(tmpDir, 'erp.db'));
} else {
  db = createDatabase(':memory:');
  seedDemoData(db);
  seedRawMaterialList(db);
}

const examples = EXAMPLES.map((e) => {
  const scope = e.as ?? owner;
  return { topic: e.topic, asked_by: roleName(scope), question: e.q, answer: builtInAnswer(db, scope, e.q).reply };
});

const out = path.resolve('assistant-dataset');
fs.mkdirSync(out, { recursive: true });

fs.writeFileSync(path.join(out, 'erp-assistant-dataset.json'), JSON.stringify({
  name: 'ERP Assistant – knowledge base and examples',
  created: new Date().toISOString().slice(0, 10),
  note: 'Built-in assistant: word rules + a naive Bayes model trained on training_sentences and on learned_from_chats (it keeps learning from daily chats). No AI service. Answers come from live ERP data through the data tools.',
  example_data: demo ? 'demo data' : 'copy of the company ERP data (contains real figures – keep it inside the company)',
  access_rules: {
    owner_admin: 'Everything, including staff logins and everyone’s activity',
    employee: 'Only the tabs ticked on their login, plus their own activity',
  },
  suggested_questions: { owner: suggestionsFor(owner), purchase_staff: suggestionsFor(buyer), sales_staff: suggestionsFor(salesStaff) },
  ...assistantKnowledge(),
  training_sentences: TRAINING,
  // wordings the assistant taught itself from the team's daily chats (added to the training at start-up)
  learned_from_chats: learnedExamples(db),
  app_guide_answers: HOWTO,
  examples,
}, null, 2));

const csvCell = (v: string) => `"${v.replace(/"/g, '""')}"`;
fs.writeFileSync(path.join(out, 'erp-assistant-examples.csv'),
  '\uFEFF' + ['Topic,Asked by,Question,Answer', ...examples.map((x) => [x.topic, x.asked_by, x.question, x.answer.replace(/\*\*/g, '')].map(csvCell).join(','))].join('\r\n'));

fs.writeFileSync(path.join(out, 'erp-assistant-finetune.jsonl'), EXAMPLES.map((e, i) => JSON.stringify({
  messages: [
    { role: 'system', content: system(e.as ?? owner) },
    { role: 'user', content: e.q },
    { role: 'assistant', content: examples[i].answer },
  ],
})).join('\n') + '\n');

db.close();
if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`Saved ${examples.length} examples (${demo ? 'demo data' : 'your ERP data'}) to ${out}`);
