import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Db } from './db.js';
import { AppError } from './validators.js';
import { runWithActor } from './context.js';
import { dailyReport, dailyReportCsv, reportDays } from './reports.js';
import { reportCatalog, reportCsv, reportParties, runReport } from './ledgerReports.js';
import { gstMonths, gstReport, gstReportCsv } from './gst.js';
import { STORE_LOCATIONS } from './db.js';
import { productCosts } from './productCosts.js';
import { shortestExpiry } from './expiry.js';
import { createJournal, deleteJournal, getJournal, listJournals, mfgOptions, updateJournal } from './manufacturing.js';
import { MAX_ROUND_OFF } from '../shared/purchaseCalc.js';
import { endOfMonth } from '../shared/expiryMonth.js';
import {
  REFUND_MODES, RETURN_CONDITIONS, RETURN_REASONS, cancelEstimate, costRates, createEstimate, createSalesReturn, getEstimate, getSalesReturn,
  listEstimates, listSalesReturns, returnableSale,
} from './salesBook.js';
import { nextSeqFor } from './workflow.js';
import { ackAlerts, listNotifications, markRead } from './notifications.js';
import { createUser, deleteUser, getUser, listUsers, staffLoginsInUse, updateUser, userLogin, userLogout, userSession, type StaffUser } from './users.js';
import { ACCESS_TABS, STAFF_ROLES, accessLabel, tabForRequest } from '../shared/access.js';
import { waConnect, waLogout, waStatus, type WaStatus } from './whatsapp.js';
import { activeEngine, askAssistant, scopeAreas, suggestionsFor, type AssistantScope, type ChatTurn } from './assistant.js';
import { forgetLearned, learningStats, rateTurn } from './assistantLearning.js';
import {
  ADJUST_REASONS, ADJUST_STORES, changePin, createStockAdjustment, pinIsSet, pinLogin, pinLogout, roleSession, setupPin, type PinRole,
  getStockAdjustment, listStockAdjustments, stockAdjustmentsCsv,
} from './stockAdjust.js';
import {
  PAYMENT_MODES, billsWithStatus, createPurchaseReturn, createSupplierPayment, getPurchaseReturn, ledgerCsv,
  listPurchaseReturns, returnableLines, supplierLedger, supplierSummary,
} from './purchaseBook.js';
import { logAudit, nextSeq } from './workflow.js';
import {
  approveQuotation,
  completeProductionWithCompliance,
  createProductionOrder,
  createPurchaseOrderFromQuotation,
  createQuotation,
  createVendorReturn,
  getGrn,
  getProductionOrder,
  getPurchaseOrder,
  getQuotation,
  inspectGrnLineQc,
  issueMaterialsToLine,
  logSfgQualityCheck,
  reallocateSurplusToSpareStore,
  receiveGrnAndCategorize,
  verifyAndPostSupplierInvoice,
} from './workflow.js';
import { WAREHOUSES, listReceipts, pendingReceipts, receiveGoods } from './goodsReceipt.js';
import { SALES_GODOWNS, SALES_PAYMENT_MODES, createCustomer, createSalesInvoice, customerBalance, getSalesInvoice, listBatches, listCustomers, listSalesInvoices } from './sales.js';
import { GODOWNS, INVOICE_TYPES, PURCHASE_PAYMENT_MODES, itemCodeFor, createPurchaseEntry, currentStock, productStock, updatePurchaseEntry, getPurchaseEntry, listPurchaseEntries, vendorCreditBalance } from './purchaseEntries.js';
import { APPROVER_ROLES, ROLES, decideVendor, requireRole, getApprovalForm, listApprovals, registerVendor, resubmitVendor, type Actor } from './vendors.js';

/** Who is doing this (sent by the screen as headers; see the "Working as" selector). */
function actorOf(req: Request): Actor | null {
  const role = String(req.header('x-user-role') || '');
  let name = '';
  try { name = decodeURIComponent(String(req.header('x-user-name') || '')).trim(); } catch { name = ''; }
  if (!(ROLES as readonly string[]).includes(role) || name.length < 2) return null;
  return { role: role as Actor['role'], name: name.slice(0, 80) };
}

const vendorBody = z.object({
  registration_type: z.enum(['OFFICIAL', 'MANUAL']).default('OFFICIAL'),
  code: z.string().trim().optional(), // empty → next VEND-### is assigned
  name: z.string().trim().min(2, 'Company name must be at least 2 characters.'),
  gstin: z.string().optional(),
  state_code: z.string().trim(),
  pan: z.string().optional(),
  contact_person: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  pincode: z.string().trim().optional(),
  payment_terms: z.string().optional(),
  supply_category: z.string().optional(),
  justification: z.string().default(''),
});

export function createApp(db: Db) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  // Remember who is making each request so the activity log / daily report shows "Done by"
  // Admin and Owner are PIN-protected: those roles only count with a valid session token OF THAT ROLE
  // Employees sign in with the username / password the Owner or Admin gave them: role and name come from that login.
  // Tokens may also come in the address (?at= / ?ut=) for downloads opened by a plain link.
  const qTok = (req: Request, k: string) => (req.method === 'GET' && typeof req.query[k] === 'string' ? String(req.query[k]) : '');
  const adminToken = (req: Request) => String(req.header('x-admin-token') || qTok(req, 'at') || '');
  const userToken = (req: Request) => String(req.header('x-user-token') || qTok(req, 'ut') || '');
  const staffOf = (req: Request): StaffUser | null => (req as any).staff ?? null;
  app.use((req, _res, next) => {
    const claimed = String(req.header('x-user-role') || '');
    const staff = userSession(db, userToken(req));
    (req as any).staff = staff;
    if (staff) {
      req.headers['x-user-role'] = staff.role;
      req.headers['x-user-name'] = encodeURIComponent(staff.name);
    } else if (claimed === 'OWNER') {
      const s = roleSession(db, adminToken(req));
      if (s && s.role === 'OWNER') req.headers['x-user-name'] = encodeURIComponent(s.name);
      else { delete req.headers['x-user-role']; delete req.headers['x-user-name']; }
    } else if (claimed === 'ADMIN' || ((STAFF_ROLES as readonly string[]).includes(claimed) && staffLoginsInUse(db))) {
      delete req.headers['x-user-role']; delete req.headers['x-user-name'];
    }
    next();
  });

  // Tab access: an employee may only work in the tabs ticked on their login. Once logins are in use,
  // nobody can change anything without signing in (employee login, or Owner PIN).
  const OPEN_PATHS = /^\/api\/(auth|owner|health)(\/|$)/;
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/') || OPEN_PATHS.test(req.path)) return next();
    const tab = tabForRequest(req.method, req.path);
    const staff = staffOf(req);
    if (staff) {
      if (tab && !staff.tabs.includes(tab)) {
        res.status(403).json({ error: { code: 'NO_ACCESS', message: `You do not have access to ${accessLabel(tab)}. Ask the Owner to give it to your login.` } });
        return;
      }
      return next();
    }
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if ((write || tab) && staffLoginsInUse(db) && !roleSession(db, adminToken(req))) {
      res.status(401).json({ error: { code: 'SIGN_IN', message: 'Sign in first.' } });
      return;
    }
    next();
  });

  app.use((req, _res, next) => {
    let name = '';
    try { name = decodeURIComponent(String(req.header('x-user-name') || '')).trim().slice(0, 80); } catch { name = ''; }
    const role = String(req.header('x-user-role') || '');
    runWithActor(name.length >= 2 ? name : null, () => next(), name.length >= 2 && (ROLES as readonly string[]).includes(role) ? role : null);
  });

  const wrap = (fn: (req: Request, res: Response) => Promise<void> | void) => (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'ERP Purchase & Production Workflow' });
  });

  // Overview / Dashboard summary
  app.get('/api/overview', wrap((_req, res) => {
    const counts = {
      vendors: (db.prepare(`SELECT COUNT(*) AS n FROM vendors`).get() as any).n,
      verified_vendors: (db.prepare(`SELECT COUNT(*) AS n FROM vendors WHERE verified = 1`).get() as any).n,
      pending_vendor_approvals: (db.prepare(`SELECT COUNT(*) AS n FROM vendors WHERE status = 'PENDING_APPROVAL'`).get() as any).n,
      approved_not_sent: (db.prepare(`SELECT COUNT(*) AS n FROM vendors WHERE status = 'APPROVED'`).get() as any).n,
      quotations: (db.prepare(`SELECT COUNT(*) AS n FROM quotations`).get() as any).n,
      purchase_orders: (db.prepare(`SELECT COUNT(*) AS n FROM purchase_orders`).get() as any).n,
      grns: (db.prepare(`SELECT COUNT(*) AS n FROM grns`).get() as any).n,
      invoices: (db.prepare(`SELECT COUNT(*) AS n FROM supplier_invoices`).get() as any).n,
      production_orders: (db.prepare(`SELECT COUNT(*) AS n FROM production_orders`).get() as any).n,
      reallocations: (db.prepare(`SELECT COUNT(*) AS n FROM stock_reallocations`).get() as any).n,
      vendor_returns: (db.prepare(`SELECT COUNT(*) AS n FROM vendor_returns`).get() as any).n,
    };
    const storeTotals = db.prepare(`SELECT store, ROUND(SUM(qty), 2) AS total_qty, COUNT(*) AS sku_count FROM stock_balances WHERE qty > 0 GROUP BY store`).all();
    const recentAudit = db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 20`).all();
    res.json({ counts, storeTotals, recentAudit });
  }));

  // Masters
  app.get('/api/products', wrap((_req, res) => {
    res.json(db.prepare(`SELECT * FROM products ORDER BY category, sku`).all());
  }));
  app.post('/api/products', wrap((req, res) => {
    const b = z.object({
      sku: z.string().trim().max(20).optional(), // empty → automatic code like SS01
      name: z.string().trim().min(1, 'Enter the product name.').max(120),
      category: z.enum(['RAW_MATERIAL', 'SPARE_PART', 'SEMI_FINISHED', 'FINISHED_GOOD']),
      unit: z.string().trim().max(10).default('PCS'),
      hsn_code: z.string().trim().max(8).default(''),
      gst_rate: z.number().min(0).max(28).default(18),
      standard_cost: z.number().min(0).default(0),
      reorder_level: z.number().min(0).default(0),
      // Purchase conversion: bought in purchase_unit, 1 purchase_unit = conversion × unit
      purchase_unit: z.string().trim().max(10).default(''),
      conversion: z.number().positive('Conversion must be more than 0.').max(100000).default(1),
    }).parse(req.body);
    const pUnit = b.purchase_unit.toUpperCase();
    const baseUnit = (b.unit || 'PCS').toUpperCase();
    if (pUnit && pUnit !== baseUnit && b.conversion === 1) throw new AppError(400, 'CONVERSION_NEEDED', `Enter how many ${baseUnit} are in 1 ${pUnit}.`);
    if (b.hsn_code && !/^\d{4,8}$/.test(b.hsn_code)) throw new AppError(400, 'INVALID_HSN', 'HSN code must be 4 to 8 digits.');
    if (db.prepare(`SELECT 1 FROM products WHERE lower(name) = lower(?)`).get(b.name)) throw new AppError(409, 'DUPLICATE_PRODUCT', `A product named "${b.name}" already exists.`);
    let sku = (b.sku ?? '').toUpperCase();
    if (sku) {
      if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(sku)) throw new AppError(400, 'INVALID_ITEM_CODE', 'Item code can have only letters, numbers and "-".');
      if (db.prepare(`SELECT 1 FROM products WHERE upper(sku) = ?`).get(sku)) throw new AppError(409, 'DUPLICATE_ITEM_CODE', `Item code ${sku} is already used.`);
    } else sku = itemCodeFor(db, b.name);
    const same = !pUnit || pUnit === baseUnit;
    const r = db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code, gst_rate, standard_cost, reorder_level, purchase_unit, conversion) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      sku, b.name, b.category, baseUnit, b.hsn_code, b.gst_rate, b.standard_cost, b.reorder_level, same ? baseUnit : pUnit, same ? 1 : b.conversion,
    );
    const productId = Number(r.lastInsertRowid);
    logAudit(db, 'MASTERS', 'CREATE_PRODUCT', 'product', productId, `Product ${sku} – ${b.name} added.`);
    res.status(201).json(db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId));
  }));

  // Stage 1: Supplier Verification
  app.get('/api/vendors', wrap((_req, res) => {
    res.json(db.prepare(`SELECT * FROM vendors ORDER BY id DESC`).all());
  }));
  // Step 1: Purchase Manager submits the registration (goes to Manager / Admin for approval)
  app.post('/api/vendors', wrap((req, res) => {
    requireRole(actorOf(req), ['PURCHASE_MANAGER', 'OWNER'], 'register a vendor');
    res.status(201).json(registerVendor(db, actorOf(req), vendorBody.parse(req.body)));
  }));
  // Rejected vendor: correct the details and send for approval again
  app.put('/api/vendors/:id/resubmit', wrap((req, res) => {
    requireRole(actorOf(req), ['PURCHASE_MANAGER', 'OWNER'], 'resubmit a vendor');
    res.json(resubmitVendor(db, actorOf(req), Number(req.params.id), vendorBody.parse(req.body)));
  }));
  // The approval form (vendor details, request, decision, sending, history, audit trail)
  app.get('/api/vendors/:id/approval-form', wrap((req, res) => {
    res.json(getApprovalForm(db, Number(req.params.id)));
  }));
  // Step 2: Owner / Manager approves (all checks ticked) or rejects (reason required)
  app.post('/api/vendors/:id/decision', wrap((req, res) => {
    requireRole(actorOf(req), APPROVER_ROLES, 'approve or reject vendors');
    const b = z.object({
      decision: z.enum(['APPROVE', 'REJECT']),
      remarks: z.string().max(500).optional(),
      checklist: z.record(z.boolean()).optional(),
    }).parse(req.body);
    res.json(decideVendor(db, actorOf(req), Number(req.params.id), b));
  }));
  app.get('/api/vendor-approvals', wrap((req, res) => {
    const status = req.query.status ? String(req.query.status) : undefined;
    res.json(listApprovals(db, status));
  }));

  app.get('/api/quotations', wrap((_req, res) => {
    const rows = db.prepare(`SELECT q.*, v.name AS vendor_name, v.verified AS vendor_verified FROM quotations q JOIN vendors v ON v.id = q.vendor_id ORDER BY q.id DESC`).all() as any[];
    res.json(rows);
  }));
  app.get('/api/quotations/:id', wrap((req, res) => {
    res.json(getQuotation(db, Number(req.params.id)));
  }));
  app.post('/api/quotations', wrap((req, res) => {
    const b = z.object({
      vendor_id: z.number().int().positive(),
      quote_ref: z.string().optional(), // rates are usually agreed by talking to the vendor – no vendor quote no.
      date: z.string().optional(),
      valid_until: z.string().optional(),
      delivery_days: z.number().int().positive().optional(),
      notes: z.string().optional(),
      invoice_type: z.enum(INVOICE_TYPES).default('CREDIT'),
      credit_days: z.number({ invalid_type_error: 'Enter the credit period in days.' }).int('Credit period must be whole days.').min(1, 'Credit period must be at least 1 day.').max(365, 'Credit period can be at most 365 days.').nullable().optional(),
      lines: z.array(z.object({
        product_id: z.number().int().positive(),
        qty: z.number().positive().default(1), // P/O Rate only on screen → quantity 1, real quantity goes on the Purchase Bill
        unit_rate: z.number().min(0).optional(), // defaults to the product's standard cost
        gst_rate: z.number().min(0).max(28).optional(),
      })).min(1),
    }).refine((x) => x.invoice_type !== 'CREDIT' || x.credit_days != null, { message: 'Enter the credit period (days) for a Credit invoice.', path: ['credit_days'] })
      .parse(req.body);
    res.status(201).json(createQuotation(db, { ...b, credit_days: b.invoice_type === 'CREDIT' ? b.credit_days : null }));
  }));
  app.post('/api/quotations/:id/approve', wrap((req, res) => {
    res.json(approveQuotation(db, Number(req.params.id), String(req.body?.approved_by || 'Purchase Head')));
  }));

  app.get('/api/purchase-orders', wrap((_req, res) => {
    const rows = db.prepare(
      `SELECT po.*, v.name AS vendor_name, q.number AS quotation_number FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id JOIN quotations q ON q.id = po.quotation_id ORDER BY po.id DESC`,
    ).all();
    res.json(rows);
  }));
  app.get('/api/purchase-orders/:id', wrap((req, res) => {
    res.json(getPurchaseOrder(db, Number(req.params.id)));
  }));
  app.post('/api/purchase-orders', wrap((req, res) => {
    const b = z.object({
      quotation_id: z.number().int().positive(),
      vendor_id: z.number().int().positive().optional(),
      date: z.string().optional(),
      expected_date: z.string().optional(),
      notes: z.string().optional(),
      lines: z.array(z.object({
        quotation_line_id: z.number().int().positive(),
        qty: z.number().positive(),
        unit_rate: z.number().min(0),
      })).optional(),
    }).parse(req.body);
    res.status(201).json(createPurchaseOrderFromQuotation(db, b));
  }));

  // Daily work report – every activity of one day, by section (live on screen, downloadable)
  app.get('/api/reports/days', wrap((_req, res) => {
    res.json(reportDays(db));
  }));
  // ---- Owner sign-in (PIN) ----
  app.get('/api/owner/status', wrap((req, res) => {
    const s = roleSession(db, adminToken(req));
    const mine = s?.role === 'OWNER' ? s : null;
    res.json({ pin_set: pinIsSet(db, 'OWNER'), signed_in: !!mine, name: mine?.name ?? null });
  }));
  app.post('/api/owner/setup', wrap((req, res) => { res.status(201).json(setupPin(db, 'OWNER', req.body ?? {})); }));
  app.post('/api/owner/login', wrap((req, res) => { res.json(pinLogin(db, 'OWNER', req.body ?? {})); }));
  app.post('/api/owner/logout', wrap((req, res) => { pinLogout(db, adminToken(req)); res.json({ ok: true }); }));
  app.post('/api/owner/change-pin', wrap((req, res) => { res.json(changePin(db, 'OWNER', adminToken(req), req.body ?? {})); }));

  // ---- Auth status & employee logins ----
  app.get('/api/auth/status', wrap((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ logins_in_use: staffLoginsInUse(db), user: userSession(db, userToken(req)), tabs: ACCESS_TABS });
  }));
  app.post('/api/auth/login', wrap((req, res) => { res.json(userLogin(db, req.body ?? {})); }));
  app.post('/api/auth/logout', wrap((req, res) => { userLogout(db, userToken(req)); res.json({ ok: true }); }));

  // ---- Owner: give logins to employees (name, username, password, role, tabs) ----
  const staffAdmin = (req: Request) => {
    const s = roleSession(db, adminToken(req));
    if (!s || s.role !== 'OWNER') throw new AppError(403, 'OWNER_ADMIN_ONLY', 'Only the Owner can manage staff logins – sign in with the Owner PIN.');
    return s;
  };
  app.get('/api/users', wrap((req, res) => { staffAdmin(req); res.json(listUsers(db)); }));
  app.get('/api/users/:id', wrap((req, res) => { staffAdmin(req); res.json(getUser(db, Number(req.params.id))); }));
  app.post('/api/users', wrap((req, res) => { const s = staffAdmin(req); res.status(201).json(createUser(db, s.name, req.body)); }));
  app.put('/api/users/:id', wrap((req, res) => { staffAdmin(req); res.json(updateUser(db, Number(req.params.id), req.body)); }));
  app.delete('/api/users/:id', wrap((req, res) => {
    staffAdmin(req);
    const out = deleteUser(db, Number(req.params.id));
    void waLogout(`user-${Number(req.params.id)}`);
    res.json(out);
  }));

  // ---- WhatsApp settings: Owner links WhatsApp by scanning a QR code ----
  const waKey = (req: Request) => {
    const s = roleSession(db, adminToken(req));
    if (s && s.role === 'OWNER') return { key: 'owner', who: s.name };
    throw new AppError(401, 'SIGN_IN', 'Sign in as Owner with the PIN to link WhatsApp.');
  };
  const waReply = (res: Response, who: string, st: WaStatus) => { res.setHeader('Cache-Control', 'no-store'); res.json({ ...st, who }); };
  app.get('/api/whatsapp/status', wrap((req, res) => { const w = waKey(req); waReply(res, w.who, waStatus(w.key)); }));
  app.post('/api/whatsapp/connect', wrap(async (req, res) => { const w = waKey(req); waReply(res, w.who, await waConnect(w.key)); }));
  app.post('/api/whatsapp/logout', wrap(async (req, res) => { const w = waKey(req); waReply(res, w.who, await waLogout(w.key)); }));

  // ---- ERP Assistant (chat bubble): answers only from the data this person may see ----
  const assistantScope = (req: Request): AssistantScope => {
    const staff = staffOf(req);
    if (staff) return { who: staff.name, role: staff.role, full: false, tabs: staff.tabs };
    const s = roleSession(db, adminToken(req));
    if (s) return { who: s.name, role: s.role, full: true, tabs: [] };
    throw new AppError(401, 'SIGN_IN', 'Sign in first – with your login, or as Owner / Admin with the PIN – to use the assistant.');
  };
  app.get('/api/assistant/info', wrap(async (req, res) => {
    const sc = assistantScope(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ who: sc.who, role: sc.role, full: sc.full, areas: scopeAreas(sc), suggestions: suggestionsFor(sc), engine: await activeEngine() });
  }));
  app.post('/api/assistant/chat', wrap(async (req, res) => {
    const sc = assistantScope(req);
    const message = String(req.body?.message ?? '').trim();
    if (!message) throw new AppError(400, 'MESSAGE_REQUIRED', 'Type a question first.');
    if (message.length > 1000) throw new AppError(400, 'MESSAGE_TOO_LONG', 'Please keep the question under 1000 letters.');
    const history: ChatTurn[] = (Array.isArray(req.body?.history) ? req.body.history : [])
      .slice(-10)
      .filter((h: any) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
      .map((h: any) => ({ role: h.role, text: String(h.text).slice(0, 2000) }));
    res.setHeader('Cache-Control', 'no-store');
    res.json(await askAssistant(db, sc, message, history));
  }));
  // 👍 / 👎 under an answer – the assistant learns from it (only the person who asked may rate their own answer)
  app.post('/api/assistant/feedback', wrap((req, res) => {
    const sc = assistantScope(req);
    const id = Number(req.body?.id);
    if (!Number.isInteger(id) || id <= 0 || typeof req.body?.helpful !== 'boolean') throw new AppError(400, 'BAD_FEEDBACK', 'Send the answer id and helpful: true or false.');
    const r = rateTurn(db, { who: sc.who, role: sc.role }, id, req.body.helpful);
    if (!r) throw new AppError(404, 'NOT_FOUND', 'That answer was not found.');
    res.json({ ok: true, ...r });
  }));
  // What the assistant has learned from the team's chats – Owner / Admin only (it shows how people asked)
  app.get('/api/assistant/learning', wrap((req, res) => {
    if (!assistantScope(req).full) throw new AppError(403, 'OWNER_ONLY', 'Only the Owner / Admin can review what the assistant has learned.');
    res.setHeader('Cache-Control', 'no-store');
    res.json(learningStats(db));
  }));
  app.delete('/api/assistant/learning/:id', wrap((req, res) => {
    if (!assistantScope(req).full) throw new AppError(403, 'OWNER_ONLY', 'Only the Owner / Admin can remove what the assistant has learned.');
    if (!forgetLearned(db, Number(req.params.id))) throw new AppError(404, 'NOT_FOUND', 'That learned wording was not found.');
    res.json({ ok: true });
  }));

  // ---- Stock adjustment (Admin only to create; everyone can see the register) ----
  // Shortest expiry first – per product, from the purchase batches still in stock
  app.get('/api/stock/expiry', wrap((_req, res) => { res.json(shortestExpiry(db)); }));
  app.get('/api/stock/adjust-options', wrap((_req, res) => { res.json({ reasons: ADJUST_REASONS, stores: ADJUST_STORES }); }));
  app.get('/api/stock/adjustments', wrap((req, res) => { res.json(listStockAdjustments(db, req.query)); }));
  app.get('/api/stock/adjustments.csv', wrap((req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="stock-adjustments.csv"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(stockAdjustmentsCsv(db, req.query));
  }));
  app.get('/api/stock/adjustments/:id', wrap((req, res) => { res.json(getStockAdjustment(db, Number(req.params.id))); }));
  app.post('/api/stock/adjustments', wrap((req, res) => { res.status(201).json(createStockAdjustment(db, adminToken(req), req.body ?? {})); }));

  // ---- Production: manufacturing journal (components used → product made) ----
  app.get('/api/manufacturing/options', wrap((_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(mfgOptions(db)); }));
  app.get('/api/manufacturing/journals', wrap((req, res) => { res.json(listJournals(db, req.query)); }));
  app.get('/api/manufacturing/journals/:id', wrap((req, res) => { res.json(getJournal(db, Number(req.params.id))); }));
  const mfgBody = (body: unknown) => {
    const row = z.object({ product_id: z.number().int().positive('Choose the item.'), store: z.string().optional(), qty: z.number().positive('Quantity must be more than 0.') });
    const b = z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date.').optional(),
      product_id: z.number({ invalid_type_error: 'Choose the product to make.' }).int().positive('Choose the product to make.'),
      store: z.string().optional(),
      qty: z.number({ invalid_type_error: 'Enter the quantity to make.' }).positive('Quantity to make must be more than 0.'),
      quote_price: z.number().min(0, 'Price to quote cannot be negative.').nullable().optional(),
      quote_total: z.number().min(0, 'Price to quote cannot be negative.').nullable().optional(),
      bom_id: z.number().int().positive().nullable().optional(),
      narration: z.string().max(500).nullable().optional(),
      components: z.array(row.extend({ rate: z.number().min(0, 'Rate cannot be negative.'), gst_rate: z.number().nullable().optional(), disc_pct: z.number().min(0, 'Discount cannot be negative.').max(100, 'Discount cannot be more than 100%.').nullable().optional() })).min(1, 'Add at least one component.'),
      discount_type: z.enum(['PCT', 'AMT']).optional(),
      discount_value: z.number().min(0, 'Discount cannot be negative.').nullable().optional(),
      byproducts: z.array(row.extend({ cost_pct: z.number().min(0).max(99.99, '% of cost must be below 100.') })).optional(),
      costs: z.array(z.object({ description: z.string().max(120), pct: z.number().min(0).max(1000).nullable().optional(), amount: z.number().min(0).nullable().optional() })).optional(),
      save_bom_name: z.string().max(80).nullable().optional(),
    }).parse(body);
    return b;
  };
  app.post('/api/manufacturing/journals', wrap((req, res) => { res.status(201).json(createJournal(db, mfgBody(req.body))); }));
  // Edit a production bill: same number, stock re-done
  app.put('/api/manufacturing/journals/:id', wrap((req, res) => { res.json(updateJournal(db, Number(req.params.id), mfgBody(req.body))); }));
  // Delete: raw materials back to stock, product made out of stock; the number is used again by the next bill
  // Owner / Admin notifications: everything the employees (Purchase Manager, Manager) do; deletes pop up
  const notifyRole = (req: Request) => {
    const s = roleSession(db, adminToken(req));
    if (!s) throw new AppError(403, 'OWNER_ADMIN_ONLY', 'Notifications are for the Owner and the Admin – sign in with the PIN.');
    return s.role;
  };
  app.get('/api/notifications', wrap((req, res) => { res.json(listNotifications(db, notifyRole(req), Number(req.query.limit) || 100)); }));
  app.post('/api/notifications/read', wrap((req, res) => { const up = Number(req.body?.up_to); res.json(markRead(db, notifyRole(req), up > 0 ? up : undefined)); }));
  app.post('/api/notifications/ack', wrap((req, res) => { const up = Number(req.body?.up_to); res.json(ackAlerts(db, notifyRole(req), up > 0 ? up : undefined)); }));
  app.delete('/api/manufacturing/journals/:id', wrap((req, res) => { res.json(deleteJournal(db, Number(req.params.id))); }));

  // All reports in one list (purchase / sales ledgers, notes, stock, production, GST) – open to every user
  app.get('/api/reports/catalog', wrap((_req, res) => { res.json({ reports: reportCatalog(), parties: reportParties(db) }); }));
  app.get('/api/reports/ledger', wrap((req, res) => { res.json(runReport(db, req.query as any)); }));
  app.get('/api/reports/ledger.csv', wrap((req, res) => {
    const { name, csv } = reportCsv(db, req.query as any);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }));
  app.get('/api/reports/daily', wrap((req, res) => {
    res.json(dailyReport(db, String(req.query.date || '')));
  }));
  app.get('/api/reports/daily.csv', wrap((req, res) => {
    const date = String(req.query.date || '');
    const csv = dailyReportCsv(db, date);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ERP-daily-report-${date}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }));

  // GST report – output tax (sales) vs input tax credit (purchases), set-off and tax to pay, per month
  app.get('/api/gst/months', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(gstMonths(db));
  }));
  app.get('/api/gst/report', wrap((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(gstReport(db, String(req.query.month || '')));
  }));
  app.get('/api/gst/report.csv', wrap((req, res) => {
    const month = String(req.query.month || '');
    const csv = gstReportCsv(db, month);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="GST-report-${month}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }));

  // Next document number, shown (read-only) when an entry window opens
  app.get('/api/next-number/:kind', wrap((req, res) => {
    const kinds: Record<string, [string, string]> = { purchase: ['purchase_entries', 'PE'] };
    // sales series are kept separate: with GST SI/…, without GST SB/…, estimates EST/…
    const own: Record<string, [string, string]> = { sales: ['sales_invoices', 'SI'], sales_nogst: ['sales_invoices', 'SB'], estimate: ['sales_estimates', 'EST'] };
    const kind = String(req.params.kind);
    res.setHeader('Cache-Control', 'no-store');
    if (own[kind]) { res.json({ number: nextSeqFor(db, own[kind][0], own[kind][1]) }); return; }
    const k = kinds[kind];
    if (!k) throw new AppError(404, 'NOT_FOUND', 'Unknown document type.');
    res.json({ number: nextSeq(db, k[0], k[1]) });
  }));

  // Purchase entry – supplier bill typed in (items, GST, freight, round-off, net payable)
  app.get('/api/purchase-entries', wrap((_req, res) => {
    res.json(listPurchaseEntries(db));
  }));
  app.get('/api/purchase-entries/:id', wrap((req, res) => {
    res.json(getPurchaseEntry(db, Number(req.params.id)));
  }));
  app.get('/api/vendors/:id/balance', wrap((req, res) => {
    res.json({ balance: vendorCreditBalance(db, Number(req.params.id)) });
  }));

  // Purchase bills with payment status (due / paid), returns, supplier payments and supplier ledger
  app.get('/api/purchase-bills', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(billsWithStatus(db));
  }));
  // Product buying cost comparison – best / better / average / high cost per purchase
  app.get('/api/product-costs', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(productCosts(db));
  }));
  app.get('/api/purchase-returns', wrap((_req, res) => {
    res.json(listPurchaseReturns(db));
  }));
  app.get('/api/purchase-returns/:id', wrap((req, res) => {
    res.json(getPurchaseReturn(db, Number(req.params.id)));
  }));
  app.get('/api/purchase-entries/:id/returnable', wrap((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(returnableLines(db, Number(req.params.id)));
  }));
  app.post('/api/purchase-returns', wrap((req, res) => {
    const b = z.object({
      entry_id: z.number({ invalid_type_error: 'Select the purchase bill.' }).int().positive('Select the purchase bill.'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date.').optional(),
      reason: z.string().trim().min(2, 'Enter the reason for the return.').max(200),
      notes: z.string().max(500).optional(),
      lines: z.array(z.object({
        entry_line_id: z.number().int().positive(),
        qty: z.number().min(0),
        store: z.enum(STORE_LOCATIONS),
      })).min(1, 'Enter the quantity to return.'),
    }).parse(req.body);
    res.status(201).json(createPurchaseReturn(db, b));
  }));
  app.post('/api/supplier-payments', wrap((req, res) => {
    const b = z.object({
      vendor_id: z.number({ invalid_type_error: 'Select the supplier.' }).int().positive('Select the supplier.'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date.').optional(),
      amount: z.number({ invalid_type_error: 'Enter the amount paid.' }).positive('Enter the amount paid.'),
      mode: z.enum(PAYMENT_MODES),
      reference: z.string().max(60).optional(),
      entry_id: z.number().int().positive().nullable().optional(),
      notes: z.string().max(300).optional(),
    }).parse(req.body);
    res.status(201).json(createSupplierPayment(db, b));
  }));
  app.get('/api/suppliers/summary', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(supplierSummary(db));
  }));
  app.get('/api/suppliers/:id/ledger', wrap((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(supplierLedger(db, Number(req.params.id), String(req.query.from || '') || undefined, String(req.query.to || '') || undefined));
  }));
  app.get('/api/suppliers/:id/ledger.csv', wrap((req, res) => {
    const csv = ledgerCsv(db, Number(req.params.id), String(req.query.from || '') || undefined, String(req.query.to || '') || undefined);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="supplier-ledger-${Number(req.params.id)}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }));
  const purchaseEntryBody = (body: unknown) => {
    const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date.');
    const money = z.number().min(0).optional();
    return z.object({
      date: isoDate.optional(),
      invoice_no: z.string().trim().min(1, 'Enter the supplier invoice number.').max(40),
      invoice_date: isoDate,
      po_id: z.number().int().positive().nullable().optional(),
      vendor_id: z.number({ invalid_type_error: 'Select the supplier.' }).int().positive('Select the supplier.'),
      reverse_charge: z.boolean().optional(),
      payment_mode: z.enum(PURCHASE_PAYMENT_MODES).default('CREDIT'),
      credit_days: z.number().int().min(1).max(365).nullable().optional(),
      godown: z.enum(GODOWNS).default('MAIN_GODOWN'),
      cess: money, discount: money, freight: money, tcs: money,
      round_off: z.number().min(-MAX_ROUND_OFF, `Round off can be at most ₹${MAX_ROUND_OFF} either way.`).max(MAX_ROUND_OFF, `Round off can be at most ₹${MAX_ROUND_OFF} either way.`).nullable().optional(),
      bill_amount: z.number({ invalid_type_error: 'Enter the bill amount.' }).min(0).optional(),
      notes: z.string().max(500).optional(),
      lines: z.array(z.object({
        product_id: z.number().int().positive('Select the item.').nullable().optional(),
        new_product: z.object({
          name: z.string().trim().min(1, 'Enter the product name.').max(120),
          sku: z.string().max(20).optional(),
          unit: z.string().max(10).optional(),
        }).nullable().optional(),
        description: z.string().max(200).optional(),
        batch_no: z.string().max(40, 'Batch no. is too long (max 40).').nullable().optional(),
        expiry_date: z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/, 'Expiry must be a month (mm/yyyy).').refine((v) => endOfMonth(v) != null, 'Expiry month must be 01 to 12.').nullable().optional().or(z.literal('')),
        qty: z.number().positive('Quantity must be more than 0.'),
        mrp: z.number().min(0).optional(),
        rate: z.number().min(0, 'Rate cannot be negative.'),
        disc_pct: z.number().min(0).max(100, 'Disc % must be between 0 and 100.').optional(),
        disc_amt: z.number().min(0).nullable().optional(),
        gst_rate: z.number().min(0).max(28).optional(),
      }).refine((l) => l.product_id != null || l.new_product != null, 'Select or type the product name.')).min(1, 'Add at least one item.'),
    }).superRefine((x, ctx) => {
      if (x.payment_mode === 'CREDIT' && x.credit_days == null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter Credit Days for a Credit invoice.', path: ['credit_days'] });
    }).parse(body);
  };
  app.post('/api/purchase-entries', wrap((req, res) => {
    res.status(201).json(createPurchaseEntry(db, { ...purchaseEntryBody(req.body), created_by: actorOf(req)?.name }));
  }));
  app.put('/api/purchase-entries/:id', wrap((req, res) => {
    res.json(updatePurchaseEntry(db, Number(req.params.id), purchaseEntryBody(req.body)));
  }));

  // Sales – customers and sales entry (our GST invoice; goods go out of the chosen store)
  app.get('/api/customers', wrap((_req, res) => {
    res.json(listCustomers(db));
  }));
  app.post('/api/customers', wrap((req, res) => {
    const b = z.object({
      code: z.string().max(20).optional(),
      name: z.string().max(120),
      gstin: z.string().max(15).optional(),
      state_code: z.string().trim(),
      address: z.string().max(300).optional(),
      pincode: z.string().max(6).optional(),
      phone: z.string().max(20),
      email: z.string().max(120).optional(),
      contact_person: z.string().max(80).optional(),
    }).parse(req.body);
    res.status(201).json(createCustomer(db, b));
  }));
  app.get('/api/customers/:id/balance', wrap((req, res) => {
    res.json({ balance: customerBalance(db, Number(req.params.id)) });
  }));
  app.get('/api/sales-invoices', wrap((_req, res) => {
    res.json(listSalesInvoices(db));
  }));
  app.get('/api/sales-invoices/:id', wrap((req, res) => {
    res.json(getSalesInvoice(db, Number(req.params.id)));
  }));
  app.post('/api/sales-invoices', wrap((req, res) => {
    const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date.');
    const money = z.number().min(0).optional();
    const b = z.object({
      date: isoDate.optional(),
      customer_id: z.number({ invalid_type_error: 'Select the customer.' }).int().positive('Select the customer.'),
      order_no: z.string().max(40).optional(),
      order_date: isoDate.nullable().optional(),
      reverse_charge: z.boolean().optional(),
      payment_mode: z.enum(SALES_PAYMENT_MODES),
      godown: z.enum(SALES_GODOWNS).optional(), // left out → each item goes out of its own store
      customer_gstin: z.string().max(15).nullable().optional(),
      cess: money, discount: money, freight: money, tcs: money,
      notes: z.string().max(500).optional(),
      gst_bill: z.boolean().optional(),
      estimate_id: z.number().int().positive().nullable().optional(),
      lines: z.array(z.object({
        product_id: z.number({ invalid_type_error: 'Select the item.' }).int().positive('Select the item.'),
        description: z.string().max(200).optional(),
        batch_no: z.string().max(40).nullable().optional(),
        qty: z.number().positive('Quantity must be more than 0.'),
        mrp: z.number().min(0).optional(),
        rate: z.number().min(0, 'Rate cannot be negative.'),
        disc_pct: z.number().min(0).max(100, 'Disc % must be between 0 and 100.').optional(),
        disc_amt: z.number().min(0).nullable().optional(),
        gst_rate: z.number().min(0).max(28).optional(),
      })).min(1, 'Add at least one item.'),
    }).parse(req.body);
    res.status(201).json(createSalesInvoice(db, { ...b, created_by: actorOf(req)?.name }));
  }));

  // ---- Sales book: estimates (profit / loss) and sales returns (with / without GST) ----
  app.get('/api/sales/cost-rates', wrap((_req, res) => { res.json(costRates(db)); }));
  app.get('/api/sales/return-options', wrap((_req, res) => { res.json({ reasons: RETURN_REASONS, refund_modes: REFUND_MODES, conditions: RETURN_CONDITIONS }); }));
  app.get('/api/sales-estimates', wrap((_req, res) => { res.json(listEstimates(db)); }));
  app.get('/api/sales-estimates/:id', wrap((req, res) => { res.json(getEstimate(db, Number(req.params.id))); }));
  app.post('/api/sales-estimates', wrap((req, res) => {
    const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date.');
    const b = z.object({
      customer_id: z.number({ invalid_type_error: 'Select the customer.' }).int().positive('Select the customer.'),
      date: isoDate.optional(),
      valid_until: isoDate.nullable().optional().or(z.literal('')),
      gst_bill: z.boolean().optional(),
      discount: z.number().min(0).optional(),
      freight: z.number().min(0).optional(),
      notes: z.string().max(500).optional(),
      lines: z.array(z.object({
        product_id: z.number({ invalid_type_error: 'Select the item.' }).int().positive('Select the item.'),
        description: z.string().max(200).optional(),
        qty: z.number().positive('Quantity must be more than 0.'),
        rate: z.number().min(0, 'Rate cannot be negative.'),
        disc_pct: z.number().min(0).max(100).optional(),
        disc_amt: z.number().min(0).nullable().optional(),
        gst_rate: z.number().min(0).max(28).optional(),
      })).min(1, 'Add at least one item.'),
    }).parse(req.body);
    res.status(201).json(createEstimate(db, { ...b, valid_until: b.valid_until || null, created_by: actorOf(req)?.name }));
  }));
  app.post('/api/sales-estimates/:id/cancel', wrap((req, res) => {
    res.json(cancelEstimate(db, Number(req.params.id), String(req.body?.reason ?? '')));
  }));
  app.get('/api/sales-invoices/:id/returnable', wrap((req, res) => { res.json(returnableSale(db, Number(req.params.id))); }));
  app.get('/api/sales-returns', wrap((_req, res) => { res.json(listSalesReturns(db)); }));
  app.get('/api/sales-returns/:id', wrap((req, res) => { res.json(getSalesReturn(db, Number(req.params.id))); }));
  app.post('/api/sales-returns', wrap((req, res) => {
    const b = z.object({
      invoice_id: z.number({ invalid_type_error: 'Choose the sale.' }).int().positive('Choose the sale.'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date.').optional(),
      reason_code: z.string().max(20),
      reason: z.string().max(300),
      refund_mode: z.enum(REFUND_MODES),
      lines: z.array(z.object({
        line_id: z.number().int().positive(),
        qty: z.number().min(0),
        condition: z.enum(RETURN_CONDITIONS),
      })).min(1, 'Enter the quantity returned.'),
    }).parse(req.body);
    res.status(201).json(createSalesReturn(db, { ...b, created_by: actorOf(req)?.name }));
  }));

  app.get('/api/invoices', wrap((_req, res) => {
    const rows = db.prepare(
      `SELECT si.*, v.name AS vendor_name, po.number AS po_number FROM supplier_invoices si JOIN vendors v ON v.id = si.vendor_id JOIN purchase_orders po ON po.id = si.po_id ORDER BY si.id DESC`,
    ).all();
    res.json(rows);
  }));
  app.post('/api/invoices', wrap((req, res) => {
    const b = z.object({
      po_id: z.number().int().positive(),
      grn_id: z.number().int().positive().optional(),
      vendor_invoice_no: z.string().min(1),
      invoice_date: z.string().optional(),
      lines: z.array(z.object({
        grn_line_id: z.number().int().positive(),
        qty: z.number().positive(),
        unit_rate: z.number().min(0),
      })).min(1),
    }).parse(req.body);
    res.status(201).json(verifyAndPostSupplierInvoice(db, b));
  }));

  // Stage 2: Inventory Categorization (GRN + QC + Balances)
  // 2A. Receive Goods against a purchase entry: check each billed item and send it to a warehouse
  app.get('/api/receipts/pending', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(pendingReceipts(db));
  }));
  app.get('/api/receipts', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listReceipts(db));
  }));
  app.post('/api/receipts', wrap((req, res) => {
    const b = z.object({
      vendor_id: z.number({ invalid_type_error: 'Choose the supplier.' }).int().positive('Choose the supplier.'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date.').optional(),
      notes: z.string().max(500).optional(),
      lines: z.array(z.object({
        pe_line_id: z.number().int().positive(),
        received_qty: z.number({ invalid_type_error: 'Enter the quantity received.' }).min(0, 'Quantity cannot be negative.'),
        damaged_qty: z.number().min(0, 'Damaged quantity cannot be negative.').optional(),
        store: z.enum(WAREHOUSES, { errorMap: () => ({ message: 'Choose the warehouse.' }) }),
      })).min(1, 'Mark at least one product.'),
    }).parse(req.body);
    res.status(201).json(receiveGoods(db, { ...b, created_by: actorOf(req)?.name }));
  }));
  app.get('/api/grns', wrap((_req, res) => {
    const rows = db.prepare(
      `SELECT g.*, po.number AS po_number, v.name AS vendor_name FROM grns g JOIN purchase_orders po ON po.id = g.po_id JOIN vendors v ON v.id = g.vendor_id ORDER BY g.id DESC`,
    ).all() as any[];
    for (const r of rows) {
      r.lines = db.prepare(`SELECT gl.*, p.sku, p.name AS product_name, p.unit FROM grn_lines gl JOIN products p ON p.id = gl.product_id WHERE gl.grn_id = ?`).all(r.id);
    }
    res.json(rows);
  }));
  app.get('/api/grns/:id', wrap((req, res) => {
    res.json(getGrn(db, Number(req.params.id)));
  }));
  app.post('/api/grns', wrap((req, res) => {
    const b = z.object({
      po_id: z.number().int().positive(),
      date: z.string().optional(),
      vehicle_no: z.string().optional(),
      qc_required: z.boolean().optional(),
      notes: z.string().optional(),
      lines: z.array(z.object({
        po_line_id: z.number().int().positive(),
        received_qty: z.number().positive(),
        damaged_qty: z.number().min(0).optional(),
        rejected_qty: z.number().min(0).optional(),
      })).min(1),
    }).parse(req.body);
    res.status(201).json(receiveGrnAndCategorize(db, b));
  }));
  app.post('/api/grn-lines/:id/qc', wrap((req, res) => {
    const b = z.object({ result: z.enum(['PASSED', 'FAILED']) }).parse(req.body);
    res.json(inspectGrnLineQc(db, Number(req.params.id), b.result));
  }));

  // Current stock (filled automatically by purchase entries; sales take it out)
  app.get('/api/stock/current', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(currentStock(db));
  }));
  // Stock by batch (purchase entry batches minus what was sold from each) – used by Sales Entry
  app.get('/api/stock/batches', wrap((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listBatches(db));
  }));
  app.get('/api/stock/current/:productId', wrap((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(productStock(db, Number(req.params.productId)));
  }));
  app.get('/api/stock/balances', wrap((req, res) => {
    const store = req.query.store ? String(req.query.store) : null;
    const sql = `SELECT sb.product_id, sb.store, sb.qty, sb.updated_at, p.sku, p.name AS product_name, p.category, p.unit
                 FROM stock_balances sb JOIN products p ON p.id = sb.product_id
                 ${store ? 'WHERE sb.store = ?' : 'WHERE sb.qty > 0'} ORDER BY sb.store, p.sku`;
    res.json(store ? db.prepare(sql).all(store) : db.prepare(sql).all());
  }));
  app.get('/api/stock/ledger', wrap((_req, res) => {
    res.json(
      db.prepare(`SELECT sl.*, p.sku, p.name AS product_name, p.unit FROM stock_ledger sl JOIN products p ON p.id = sl.product_id ORDER BY sl.id DESC LIMIT 100`).all(),
    );
  }));

  // Stage 3: Production Integration
  app.get('/api/production/lines', wrap((_req, res) => {
    res.json(db.prepare(`SELECT * FROM production_lines ORDER BY id`).all());
  }));
  app.get('/api/production/orders', wrap((_req, res) => {
    const rows = db.prepare(
      `SELECT mo.*, pl.code AS line_code, pl.name AS line_name, p.sku AS fg_sku, p.name AS fg_name
       FROM production_orders mo JOIN production_lines pl ON pl.id = mo.line_id JOIN products p ON p.id = mo.fg_product_id ORDER BY mo.id DESC`,
    ).all() as any[];
    for (const r of rows) {
      r.materials = db.prepare(`SELECT pom.*, p.sku, p.name AS product_name, p.unit FROM production_order_materials pom JOIN products p ON p.id = pom.product_id WHERE pom.order_id = ?`).all(r.id);
      r.sfg_checks = db.prepare(`SELECT * FROM sfg_qc_checks WHERE order_id = ? ORDER BY id DESC`).all(r.id);
      r.fg_checks = db.prepare(`SELECT * FROM fg_compliance_checks WHERE order_id = ? ORDER BY id DESC`).all(r.id);
    }
    res.json(rows);
  }));
  app.get('/api/production/orders/:id', wrap((req, res) => {
    res.json(getProductionOrder(db, Number(req.params.id)));
  }));
  app.post('/api/production/orders', wrap((req, res) => {
    const b = z.object({
      line_id: z.number().int().positive(),
      fg_product_id: z.number().int().positive(),
      planned_qty: z.number().positive(),
      materials: z.array(z.object({ product_id: z.number().int().positive(), required_qty: z.number().positive() })).min(1),
      notes: z.string().optional(),
    }).parse(req.body);
    res.status(201).json(createProductionOrder(db, b));
  }));
  app.post('/api/production/orders/:id/issue', wrap((req, res) => {
    res.json(issueMaterialsToLine(db, Number(req.params.id), req.body?.lines));
  }));
  app.post('/api/production/orders/:id/sfg-qc', wrap((req, res) => {
    const b = z.object({
      stage_name: z.string().min(1),
      parameter_name: z.string().min(1),
      min_spec: z.number().optional(),
      max_spec: z.number().optional(),
      measured_value: z.number(),
      inspector: z.string().min(1),
      notes: z.string().optional(),
    }).parse(req.body);
    res.status(201).json(logSfgQualityCheck(db, Number(req.params.id), b));
  }));
  app.post('/api/production/orders/:id/complete', wrap((req, res) => {
    const b = z.object({
      good_qty: z.number().min(0),
      rejected_qty: z.number().min(0).optional(),
      standard_code: z.string().min(1),
      inspector: z.string().min(1),
      consumed_materials: z.array(z.object({ product_id: z.number().int().positive(), consumed_qty: z.number().min(0) })).optional(),
      notes: z.string().optional(),
    }).parse(req.body);
    res.json(completeProductionWithCompliance(db, Number(req.params.id), b));
  }));

  // Stage 4: Stock Management (Surplus Reallocation & Vendor Returns)
  app.get('/api/stock/reallocations', wrap((_req, res) => {
    res.json(
      db.prepare(`SELECT sr.*, p.sku, p.name AS product_name, p.unit FROM stock_reallocations sr JOIN products p ON p.id = sr.product_id ORDER BY sr.id DESC`).all(),
    );
  }));
  app.post('/api/stock/reallocate', wrap((req, res) => {
    const b = z.object({
      product_id: z.number().int().positive(),
      from_store: z.enum(['WIP_LINE', 'RAW_MATERIAL_STORE']),
      qty: z.number().positive(),
      production_order_id: z.number().int().positive().optional(),
      reason: z.string().min(2),
      created_by: z.string().optional(),
    }).parse(req.body);
    res.status(201).json(reallocateSurplusToSpareStore(db, b));
  }));

  app.get('/api/vendor-returns', wrap((_req, res) => {
    res.json(
      db.prepare(`SELECT vr.*, v.name AS vendor_name FROM vendor_returns vr JOIN vendors v ON v.id = vr.vendor_id ORDER BY vr.id DESC`).all(),
    );
  }));
  app.post('/api/vendor-returns', wrap((req, res) => {
    const b = z.object({
      vendor_id: z.number().int().positive(),
      invoice_id: z.number().int().positive().optional(),
      grn_id: z.number().int().positive().optional(),
      date: z.string().optional(),
      reason: z.string().min(2),
      lines: z.array(z.object({
        product_id: z.number().int().positive(),
        from_store: z.enum(['DAMAGED_HOLD', 'QUARANTINE', 'RAW_MATERIAL_STORE', 'SPARE_PARTS_STORE']),
        qty: z.number().positive(),
        unit_rate: z.number().min(0),
        gst_rate: z.number().min(0).max(28).optional(),
      })).min(1),
    }).parse(req.body);
    res.status(201).json(createVendorReturn(db, b));
  }));

  // Serve built frontend in production
  const distWeb = path.join(process.cwd(), 'dist', 'web');
  if (fs.existsSync(distWeb)) {
    app.use(express.static(distWeb));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(distWeb, 'index.html')));
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err?.name === 'ZodError') {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: err.issues?.[0]?.message ?? 'Invalid request payload.', details: err.issues } });
      return;
    }
    if (String(err?.message || '').includes('UNIQUE constraint failed')) {
      res.status(409).json({ error: { code: 'CONFLICT', message: 'A record with this unique code or invoice number already exists.' } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: err?.message ?? 'Unexpected server error.' } });
  });

  return app;
}
