/**
 * The ERP Assistant's "brain": a training dataset + a small learning model (naive Bayes text classifier),
 * written in plain TypeScript – no API, no downloaded AI model, works offline and costs nothing.
 *
 * TRAINING below holds example sentences for every kind of question people ask. When the server starts,
 * the model learns which words point to which intent, so it also understands sentences it never saw
 * ("did any vendor wait for approval?", "is anything stuck?"). Add more sentences any time to teach it more.
 */

// ---------------------------------------------------------------- training dataset
export const TRAINING: Record<string, string[]> = {
  // ---- data questions (answered from the live ERP data)
  purchase_orders: [
    'any pending purchase orders', 'is there any pending in purchase order', 'show open purchase orders', 'which purchase orders are not received yet',
    'pending po', 'list of po', 'how many purchase orders are open', 'orders waiting for delivery', 'which orders are still to come',
    'po status', 'did we receive all the purchase orders', 'which pos are late', 'overdue purchase orders', 'purchase orders not delivered',
    'what orders did we place', 'show me the purchase orders', 'orders from vendors pending', 'is anything pending from the vendor side',
    'are all orders delivered', 'how many orders are partly received', 'which supplier has not delivered yet', 'goods not yet arrived for order',
  ],
  approvals: [
    'anything waiting for approval', 'did any was in waiting to approval', 'what is waiting for my approval', 'pending approvals',
    'is there anything to approve', 'any approval pending', 'what do i need to approve', 'anything waiting for me', 'items waiting for approval',
    'approval list', 'anything to verify', 'any request waiting', 'do i have to approve something', 'what needs my sign off',
    'is anything stuck for approval', 'waiting to be approved', 'pending for approval', 'any pending verification',
  ],
  vendors: [
    'show vendors', 'list all vendors', 'how many vendors do we have', 'vendor details', 'supplier list', 'who are our suppliers',
    'vendor contact number', 'phone number of vendor', 'gstin of vendor', 'vendors waiting for verification', 'new vendors added',
    'which vendors are not verified', 'is vendor verified', 'any vendor to approve', 'vendor named bharat', 'find supplier',
    'tell me about the vendor', 'vendor information', 'inactive vendors', 'latest vendors',
  ],
  quotations: [
    'show quotations', 'latest quotations', 'quotations waiting for approval', 'any quotes pending', 'draft quotations',
    'which quotation was approved', 'rejected quotations', 'how many quotations', 'quote from vendor', 'rfq status', 'price quotes received',
    'any quotation to approve', 'quotation list', 'converted quotations',
  ],
  purchase_bills: [
    'how much do we owe vendors', 'pending payments to vendors', 'outstanding to suppliers', 'vendor dues', 'unpaid bills',
    'what is the payable amount', 'how much to pay suppliers', 'purchases this month', 'how much did we buy', 'total purchase amount',
    'purchase bills list', 'how much did we spend', 'supplier balance', 'which vendor do we owe the most', 'bills not paid',
    'how much money is due to vendors', 'purchase total last month', 'biggest supplier', 'supplier payments pending',
  ],
  damage_and_returns: [
    'which vendor gave damaged goods', 'damaged products', 'did we receive any damage', 'credit notes made', 'show credit notes',
    'goods returned to vendor', 'which items were broken', 'any defective material', 'short supply from vendor', 'rejected goods',
    'which damaged goods have no credit note', 'purchase returns', 'debit note to vendor', 'damaged stock', 'faulty items received',
    'which vendor sent damaged products and did we raise credit note', 'any replacement needed', 'quality problem in delivery',
  ],
  goods_receipts: [
    'goods received today', 'what came in today', 'deliveries this week', 'grn list', 'did the goods arrive', 'material received',
    'bills waiting for goods receipt', 'goods not checked in', 'inward this month', 'what was delivered', 'receipts this month',
    'any delivery pending to check in', 'stock arrived',
  ],
  stock: [
    'which items are low on stock', 'stock of cement', 'how much stock do we have', 'is bearing available', 'inventory status',
    'what is running out', 'items to reorder', 'current stock', 'quantity in store', 'do we have steel', 'stock level',
    'out of stock items', 'how many pieces left', 'godown stock', 'stock in raw material store', 'available quantity',
    'what should we reorder', 'shortage of material', 'can you check whether we have bearings', 'do we have cement', 'check if we have steel in stock',
    'have we got enough material', 'is there enough stock',
  ],
  production: [
    'production this week', 'what did we manufacture', 'how much did we produce', 'production today', 'manufacturing journal',
    'finished goods made', 'production cost', 'what was made this month', 'output of factory', 'production report',
  ],
  sales: [
    'sales this month', 'how much did we sell', 'sales today', 'any sales today', 'revenue this month', 'top customers',
    'sales invoices', 'who bought the most', 'total sales this year', 'customer list', 'how many customers', 'sales report',
    'estimates given', 'sales returns', 'how much income', 'best customer', 'how was business today',
  ],
  business_report: [
    'gst this month', 'how much gst to pay', 'tax payable', 'compare purchases and sales', 'month wise report', 'profit',
    'business trend', 'gst collected', 'input tax credit', 'purchase vs sales', 'monthly report',
  ],
  staff_logins: [
    'show staff logins', 'list employees', 'who has access', 'staff list', 'which users can login', 'employee logins',
    'who can open sales', 'team members', 'when did staff last sign in', 'users in the system',
  ],
  activity: [
    'what happened today', 'what did i do today', 'activity log', 'who did what', 'work done today', 'recent changes',
    'what did the staff do', 'any updates today', 'history of changes', 'what was done yesterday', 'latest activity',
  ],
  summary: [
    'business summary', 'give me an overview', 'how are we doing', 'dashboard', 'update me', 'brief me', 'overall status',
    'how is the business', 'quick summary', 'what is the status of everything', 'tell me everything important',
  ],

  // ---- conversation
  greeting: ['hi', 'hello', 'hey', 'hai', 'good morning', 'good afternoon', 'good evening', 'namaste', 'vanakkam', 'hello there', 'hi assistant', 'hey buddy'],
  how_are_you: ['how are you', 'how are you doing', 'how is it going', 'are you fine', 'how do you do', 'whats up', 'how have you been'],
  who_are_you: ['who are you', 'what are you', 'what is your name', 'are you a bot', 'are you human', 'are you chatgpt', 'who made you', 'are you ai'],
  capabilities: ['what can you do', 'help', 'what can i ask', 'how can you help me', 'what do you know', 'show me what you can do', 'menu', 'options', 'guide me'],
  thanks: ['thanks', 'thank you', 'thank you so much', 'thanks a lot', 'great thanks', 'super', 'nice', 'awesome', 'good job', 'well done', 'perfect', 'very helpful'],
  bye: ['bye', 'goodbye', 'see you', 'good night', 'talk later', 'thats all', 'nothing else', 'ok bye'],
  affirm: ['yes', 'yeah', 'yes please', 'sure', 'ok', 'okay', 'go ahead', 'please do', 'tell me', 'show me'],
  deny: ['no', 'no thanks', 'not now', 'nope', 'no need', 'leave it'],
  repeat: [
    'thats what i already asked', 'i already asked you', 'i asked you that', 'that is what i asked', 'answer my question',
    'you did not understand', 'you didnt get it', 'thats not what i asked', 'wrong answer', 'not correct', 'i told you already',
    'again', 'repeat', 'say again', 'come again', 'what about my question', 'read my question again',
  ],
  more: ['show more', 'more details', 'tell me more', 'give details', 'which ones', 'list them', 'show all', 'explain', 'full list', 'what are they', 'details please'],
  joke: ['tell me a joke', 'make me laugh', 'say something funny', 'joke'],
  time_now: ['what time is it', 'what is the date today', 'today date', 'what day is it'],

  // ---- how to use the app
  howto_purchase_order: ['how do i create a purchase order', 'how to raise po', 'where do i make a purchase order', 'steps to create po', 'how to order from vendor'],
  howto_vendor: ['how do i add a vendor', 'how to create new vendor', 'where to register supplier', 'how to approve a vendor', 'add new supplier'],
  howto_bill: ['how do i enter a purchase bill', 'how to add supplier bill', 'where to enter purchase invoice', 'how to record purchase'],
  howto_credit_note: ['how do i make a credit note', 'how to return goods to vendor', 'how to create credit note', 'where is credit note'],
  howto_payment: ['how do i pay a vendor', 'how to record supplier payment', 'where to enter payment', 'how to pay supplier bill'],
  howto_receive: ['how do i receive goods', 'how to check in delivery', 'how to make grn', 'where to receive material'],
  howto_sale: ['how do i make a sales invoice', 'how to create sale', 'how to bill a customer', 'where to enter sales', 'how to make estimate'],
  howto_production: ['how do i enter production', 'how to make manufacturing journal', 'how to record production', 'where to add production'],
  howto_stock: ['how do i adjust stock', 'how to correct stock', 'how to move stock between stores', 'how to add stock manually'],
  howto_staff: ['how do i add a staff login', 'how to create employee login', 'how to give access to staff', 'how to change staff password'],
  howto_whatsapp: ['how do i connect whatsapp', 'how to link whatsapp', 'whatsapp qr code', 'where is whatsapp settings'],
  howto_reports: ['where are the reports', 'how to download report', 'how to see ledger', 'where is gst report', 'how to export to excel'],
};

/** App guide answers for the how-to intents */
export const HOWTO: Record<string, string> = {
  howto_purchase_order: 'To raise a purchase order:\n• Go to **Buying › Purchase Order**\n• Press **Create new quotation** and enter the vendor’s rates\n• Press **Approve** on the quotation, then **Issue PO**\nWhen the goods come, check them in under **Receiving goods**.',
  howto_vendor: 'To add a vendor:\n• Go to **Buying › Vendors**\n• Press **Create new vendor** and fill in the name, GSTIN, phone and address\n• The Owner / Admin then verifies the vendor before purchase orders can be raised.',
  howto_bill: 'To enter a supplier’s bill:\n• Go to **Buying › Purchase Bill**\n• Pick the vendor, enter the bill number and date, and add the products with quantity and rate\n• GST is worked out for you – save, and the bill shows what is paid and what is due.',
  howto_credit_note: 'To make a credit note (goods sent back to the vendor):\n• Go to **Buying › Credit Note**\n• Choose the purchase bill, the items and quantity you are returning, and the reason (e.g. damaged)\n• Save – the stock goes down and the vendor’s due reduces.',
  howto_payment: 'To pay a vendor:\n• Go to **Buying › Supplier Ledger** (or press **Pay** on a bill in Purchase Bill)\n• Enter the amount, mode (cash, UPI, bank…) and reference\n• The bill’s due amount updates straight away.',
  howto_receive: 'To check in a delivery:\n• Open **Receiving goods**\n• Pick the supplier’s bill, enter the quantity received, and any damaged or short quantity\n• Choose the store – the stock is updated when you save.',
  howto_sale: 'To make a sale:\n• Go to **Sales › Sales Entry** – with GST or without GST\n• Pick the customer, add the products and quantity, and save\nFor a price offer use **Sales › Estimation**; for goods coming back use **Sales › Debit Note**.',
  howto_production: 'To record production:\n• Open **Production**\n• Choose the product made and the quantity – the raw materials used are filled in from its material list\n• Save – raw materials go out of stock and the finished product comes in, with its cost.',
  howto_stock: 'To correct stock:\n• Open **Stock control**\n• Use **Stock adjustment** to add or remove stock with a reason (Owner / Admin with the PIN)\n• Moving stock between stores is also done there.',
  howto_staff: 'To add a staff login (Owner / Admin):\n• Go to **Settings › Staff logins**\n• Press **Add login**, enter the name, username and password\n• Tick the tabs that person may open – they will only see those.',
  howto_whatsapp: 'To link WhatsApp:\n• Go to **Settings › WhatsApp settings**\n• Press **Generate QR**\n• On your phone: WhatsApp › Linked devices › Link a device, and scan the QR.',
  howto_reports: 'Reports are in the **Reports** tab: purchase and sales ledgers, supplier and customer statements, stock, production, GST and the daily work report. Each one can be downloaded.',
};

// ---------------------------------------------------------------- the learning model (multinomial naive Bayes)
const ALPHA = 0.1; // smoothing: how much an unseen word counts
export type Normalizer = (text: string) => string;

const stem = (w: string) => (w.length > 4 ? w.replace(/(ings|ing|ed|es|s)$/, '') : w);
export function tokens(text: string, normalize: Normalizer = (t) => t): string[] {
  const words = normalize(text.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ')).split(/\s+/).filter(Boolean).map(stem);
  const out = [...words];
  for (let i = 0; i < words.length - 1; i++) out.push(`${words[i]}_${words[i + 1]}`); // word pairs: "credit_note", "how_are"
  return out;
}

export interface Brain {
  classify(text: string): Array<{ intent: string; p: number }>;
  /** share of the words in the text the model has learned (0 = gibberish to it) */
  known(text: string): number;
}

export function trainBrain(data: Record<string, string[]> = TRAINING, normalize?: Normalizer): Brain {
  const vocab = new Set<string>();
  const counts: Record<string, Map<string, number>> = {};
  const totals: Record<string, number> = {};
  const docs: Record<string, number> = {};
  let nDocs = 0;
  for (const [intent, examples] of Object.entries(data)) {
    const m = new Map<string, number>();
    let total = 0;
    for (const ex of examples) {
      for (const t of tokens(ex, normalize)) { m.set(t, (m.get(t) ?? 0) + 1); total++; vocab.add(t); }
      nDocs++;
    }
    counts[intent] = m; totals[intent] = total; docs[intent] = examples.length;
  }
  const V = vocab.size;
  const intents = Object.keys(data);
  return {
    classify(text) {
      const ts = tokens(text, normalize).filter((t) => vocab.has(t));
      if (!ts.length) return [];
      const logp = intents.map((intent) => {
        let lp = Math.log(docs[intent] / nDocs);
        for (const t of ts) lp += Math.log(((counts[intent].get(t) ?? 0) + ALPHA) / (totals[intent] + ALPHA * V));
        return { intent, lp };
      });
      const max = Math.max(...logp.map((x) => x.lp));
      const z = logp.reduce((a, x) => a + Math.exp(x.lp - max), 0);
      return logp.map((x) => ({ intent: x.intent, p: Math.exp(x.lp - max) / z })).sort((a, b) => b.p - a.p);
    },
    known(text) {
      const ws = tokens(text, normalize).filter((t) => !t.includes('_'));
      return ws.length ? ws.filter((t) => vocab.has(t)).length / ws.length : 0;
    },
  };
}
