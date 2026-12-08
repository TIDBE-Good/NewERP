import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  ClipboardCheck,
  Factory,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Truck,
  AlertTriangle,
  ReceiptText,
  X,
  Boxes,
  Sun,
  Moon,
  UserRound,
  FileBarChart,
  ShoppingCart,
  Pencil,
  FilePlus2,
} from 'lucide-react';

import { ROLE_LABEL, api, getRole, getRoleName } from './api';
import { RoleSwitcher } from './RoleSwitcher';
import { ModuleSwitcher, getModule, setModuleStored, type ModuleId } from './ModuleSwitcher';
import { BuyingBills, GstReport, NextStep, PROD_STEPS, type ProdTab } from './ProductionModule';
import { ProductCostCompare, useProductCosts } from './CostLevels';
import {
  BUY_SECTIONS, BuyNext, BuySubNav, DebitNoteView, PurchaseBills, PurchaseOrderView, PurchaseReturns, SupplierLedger, type BuySection,
} from './PurchaseBook';
import { CurrentStock } from './Stock';
import { useTheme } from './theme';
import { ApprovalFormModal, VendorRegistration } from './VendorOnboarding';
import { QuotationFormModal } from './QuotationForm';
import { INVOICE_TYPES, PurchaseEntryModal, PurchaseEntryView, invoiceTypeLabel } from './PurchaseEntry';
import { DailyReport } from './Reports';
import { StockAdjustRegister } from './StockAdjust';
import { ShortestExpiry, useExpiry } from './Expiry';
import { SalesEntryModal, SalesInvoiceView, type SalePreset } from './Sales';
import { SalesModule } from './SalesBook';
import { GrnView, ReceiveGoods } from './ReceiveGoods';

type StageTab = 'stage1' | 'stage2' | 'stage3' | 'stage4' | 'sales' | 'reports';

export default function App() {
  const [tab, setTab] = useState<StageTab>('stage1');
  const [module, setModule] = useState<ModuleId>(getModule());
  const changeModule = (m: ModuleId) => { setModuleStored(m); setModule(m); setError(null); setNotice(null); };
  const [prodTab, setProdTab] = useState<ProdTab>(() => {
    const t = sessionStorage.getItem('erp.prodTab');
    return PROD_STEPS.some((s) => s.id === t) ? (t as ProdTab) : 'p_buying';
  });
  const goProd = (t: ProdTab) => { sessionStorage.setItem('erp.prodTab', t); setProdTab(t); setError(null); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const { theme, toggle: toggleTheme } = useTheme();
  const [openVendorId, setOpenVendorId] = useState<number | null>(null);
  const [openQuotationId, setOpenQuotationId] = useState<number | null>(null);
  const [showPurchaseEntry, setShowPurchaseEntry] = useState(false);
  const [viewPurchaseId, setViewPurchaseId] = useState<number | null>(null);
  const [viewGrnId, setViewGrnId] = useState<number | null>(null);
  const [editPurchaseId, setEditPurchaseId] = useState<number | null>(null);
  const [purchaseEntries, setPurchaseEntries] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [salesInvoices, setSalesInvoices] = useState<any[]>([]);
  const [showSalesEntry, setShowSalesEntry] = useState(false);
  const [saleGst, setSaleGst] = useState(true); // bill type of the next new sale
  const [salePreset, setSalePreset] = useState<SalePreset | null>(null); // filled from an estimate
  const newSale = (gst: boolean, preset?: SalePreset) => { setSaleGst(gst); setSalePreset(preset ?? null); setShowSalesEntry(true); };
  const [openSalesInvoiceId, setOpenSalesInvoiceId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [, setRoleTick] = useState(0); // re-draw after the role is switched
  const role = getRole();

  const [overview, setOverview] = useState<any>(null);
  const [vendors, setVendors] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [quotations, setQuotations] = useState<any[]>([]);
  const [pos, setPos] = useState<any[]>([]);
  const [grns, setGrns] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [balances, setBalances] = useState<any[]>([]);
  const [ledger, setLedger] = useState<any[]>([]);
  const [lines, setLines] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [reallocations, setReallocations] = useState<any[]>([]);
  const [returns, setReturns] = useState<any[]>([]);
  const [dataTick, setDataTick] = useState(0); // goes up every time the data is reloaded

  // Buying tab sections: Vendors → Purchase Order → Purchase Bill → Purchase Return → Supplier Ledger
  const [buySec, setBuySec] = useState<BuySection>(() => {
    const s = sessionStorage.getItem('erp.buySec');
    return BUY_SECTIONS.some((x) => x.id === s) ? (s as BuySection) : 'vendors';
  });
  const goBuy = (s: BuySection) => { sessionStorage.setItem('erp.buySec', s); setBuySec(s); setError(null); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const [presetReturnEntry, setPresetReturnEntry] = useState<number | null>(null);
  const [presetPay, setPresetPay] = useState<{ vendorId: number; entryId: number } | null>(null);
  const [viewReturnId, setViewReturnId] = useState<number | null>(null);
  const [viewPoId, setViewPoId] = useState<number | null>(null);
  // Product buying cost levels (best / better / average / high) – loaded on Purchase › Buying › 1C Purchase Bill
  const expiryInfo = useExpiry(module === 'purchase' && tab === 'stage1' ? dataTick : null);
  const productCosts = useProductCosts(module === 'purchase' && tab === 'stage1' && buySec === 'bills' ? dataTick : null);

  async function refresh() {
    try {
      const [ov, v, pr, q, po, g, inv, bal, led, ln, mo, re, ret, pe, cu, si] = await Promise.all([
        api('/api/overview'),
        api('/api/vendors'),
        api('/api/products'),
        api('/api/quotations'),
        api('/api/purchase-orders'),
        api('/api/grns'),
        api('/api/invoices'),
        api('/api/stock/balances'),
        api('/api/stock/ledger'),
        api('/api/production/lines'),
        api('/api/production/orders'),
        api('/api/stock/reallocations'),
        api('/api/vendor-returns'),
        api('/api/purchase-entries'),
        api('/api/customers'),
        api('/api/sales-invoices'),
      ]);
      setOverview(ov);
      setVendors(v);
      setProducts(pr);
      setQuotations(q);
      setPos(po);
      setGrns(g);
      setInvoices(inv);
      setBalances(bal);
      setLedger(led);
      setLines(ln);
      setOrders(mo);
      setReallocations(re);
      setReturns(ret);
      setPurchaseEntries(pe);
      setCustomers(cu);
      setSalesInvoices(si);
      setDataTick((t) => t + 1);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function run(fn: () => Promise<void>, successMsg: string) {
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(successMsg);
      await refresh();
    } catch (e: any) {
      setError(e.message);
    }
  }

  // Stage 1 Forms
  const [qForm, setQForm] = useState({ vendor_id: '', product_id: '', qty: '', invoice_type: 'CREDIT' });
  const [poQuotationId, setPoQuotationId] = useState('');

  // Stage 2 Forms

  // Stage 3 Forms
  const [moForm, setMoForm] = useState({ line_id: '', fg_product_id: '', planned_qty: '', rm_product_id: '', rm_qty: '' });
  const [sfgForm, setSfgForm] = useState({ order_id: '', stage_name: '', parameter_name: '', min_spec: '', max_spec: '', measured_value: '', inspector: '' });
  const [fgForm, setFgForm] = useState({ order_id: '', good_qty: '', rejected_qty: '', standard_code: '', inspector: '' });

  // Stage 4 Forms
  const [realForm, setRealForm] = useState({ product_id: '', from_store: 'WIP_LINE', qty: '', reason: '' });
  const [retForm, setRetForm] = useState({ vendor_id: '', product_id: '', from_store: 'DAMAGED_HOLD', qty: '', unit_rate: '', reason: '' });

  const steps = [
    { id: 'stage1', label: '1. Buying', sub: 'Vendors, quotations, POs, bills', icon: ShieldCheck },
    { id: 'stage2', label: '2. Receiving goods', sub: 'Check in deliveries, see stock', icon: PackageCheck },
    { id: 'stage3', label: '3. Production', sub: 'Make products, quality checks', icon: Factory },
    { id: 'stage4', label: '4. Stock control', sub: 'Current stock – updated from purchase entries', icon: RotateCcw },
    { id: 'sales', label: '5. Sales', sub: 'Customers, sales invoices, stock to sell', icon: ShoppingCart },
    { id: 'reports', label: '6. Reports', sub: 'Daily work report – updates live, download or print', icon: FileBarChart },
  ] as const;


  // Success messages disappear by themselves after a few seconds
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  const grnLinesFlat = grns.flatMap((g) =>
    (g.lines || []).map((l: any) => ({ ...l, grn_number: g.number, po_id: g.po_id })),
  );

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 dark:bg-slate-950">
      {/* Top bar */}
      <header className="sticky top-0 z-30 shadow-sm print:hidden">
        <div className="bg-slate-900 text-white dark:border-b dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-white shadow-inner dark:bg-indigo-500">
                <Boxes className="h-[18px] w-[18px]" />
              </span>
              <div className="min-w-0 leading-tight">
                <div className="truncate text-[15px] font-semibold tracking-tight dark:text-white">ERP Suite</div>
                <div className="truncate text-xs text-slate-400 dark:text-slate-400">Purchase & Production</div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <RoleSwitcher onChange={() => { setRoleTick((t) => t + 1); setError(null); setNotice(`Now working as ${getRoleName()} (${ROLE_LABEL[getRole()]}).`); refresh(); }} />
              <button
                onClick={toggleTheme}
                title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-700 px-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                <span className="hidden sm:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
              </button>
              <button
                onClick={refresh}
                title="Load the latest data"
                aria-label="Refresh"
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-700 px-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <RefreshCw className="h-4 w-4" /> <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          </div>
        </div>

        {/* Section tabs */}
        <nav className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" aria-label="Sections">
          <div className="mx-auto flex max-w-7xl items-stretch gap-2 px-2 sm:px-4">
          <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
            {module === 'production' && PROD_STEPS.map((s, i) => {
              const Icon = s.icon;
              const active = prodTab === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => goProd(s.id)}
                  aria-current={active ? 'page' : undefined}
                  title={s.sub}
                  className={`group flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm font-medium transition-colors ${
                    active
                      ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                      : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:text-slate-400 dark:hover:border-slate-600 dark:hover:text-slate-100'
                  }`}
                >
                  <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                    active ? 'bg-indigo-600 text-white dark:bg-indigo-500 dark:text-white' : 'bg-slate-100 text-slate-600 group-hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:group-hover:bg-slate-700'
                  }`}>{i + 1}</span>
                  <Icon className="hidden h-4 w-4 sm:block" />
                  <span>{s.label}</span>
                </button>
              );
            })}
            {module === 'purchase' && steps.map((s, i) => {
              const Icon = s.icon;
              const active = tab === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => { setTab(s.id); setError(null); }}
                  aria-current={active ? 'page' : undefined}
                  title={s.sub}
                  className={`group flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm font-medium transition-colors ${
                    active
                      ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                      : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:text-slate-400 dark:hover:border-slate-600 dark:hover:text-slate-100'
                  }`}
                >
                  <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                    active ? 'bg-indigo-600 text-white dark:bg-indigo-500 dark:text-white' : 'bg-slate-100 text-slate-600 group-hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:group-hover:bg-slate-700'
                  }`}>{i + 1}</span>
                  <Icon className="hidden h-4 w-4 sm:block" />
                  <span>{s.label.replace(/^\d+\.\s*/, '')}</span>
                </button>
              );
            })}
          </div>
          <ModuleSwitcher value={module} onChange={changeModule} />
          </div>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {/* Page title */}
        <div className="print:hidden flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-2xl">{module === 'production' ? `Production · ${PROD_STEPS.find((s) => s.id === prodTab)?.label}` : steps.find((s) => s.id === tab)?.label.replace(/^\d+\.\s*/, '')}</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">{module === 'production' ? PROD_STEPS.find((s) => s.id === prodTab)?.sub : steps.find((s) => s.id === tab)?.sub}</p>
          </div>
        </div>

        {error && (
          <div role="alert" className="print:hidden flex items-start gap-2 rounded-md border border-red-200 dark:border-red-900 border-l-4 border-l-red-600 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1"><strong>Could not do that: </strong>{error}</span>
            <button onClick={() => setError(null)} className="rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-900/40" aria-label="Dismiss message"><X className="h-4 w-4" /></button>
          </div>
        )}
        {notice && (
          <div role="status" className="print:hidden flex items-start gap-2 rounded-md border border-emerald-200 dark:border-emerald-900 border-l-4 border-l-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{notice}</span>
            <button onClick={() => setNotice(null)} className="rounded p-0.5 hover:bg-emerald-100 dark:hover:bg-emerald-900/40" aria-label="Dismiss message"><X className="h-4 w-4" /></button>
          </div>
        )}

        {/* PRODUCTION MODULE – Buying → Stock → Sales → GST (same records as Purchase) */}
        {module === 'production' && (
          <>
            {prodTab === 'p_buying' && (
              <div className="space-y-5">
                <BuyingBills entries={purchaseEntries} onNew={() => setShowPurchaseEntry(true)} onView={setViewPurchaseId} onEdit={setEditPurchaseId} />
                <ReceiveGoods refreshKey={purchaseEntries}
                  onReceived={(g) => run(async () => {}, `${g.number}: goods checked and put in the store. Next: see them in 2. Stock.`)} />
                <NextStep tab="p_buying" onGo={goProd} note="Bills entered and goods received?" />
              </div>
            )}

            {prodTab === 'p_stock' && (
              <div className="space-y-5">
                <CurrentStock key={dataTick} />
                <NextStep tab="p_stock" onGo={goProd} note="Stock looks right?" />
              </div>
            )}

            {prodTab === 'p_sales' && (
              <div className="space-y-5">
                <SalesModule customers={customers} invoices={salesInvoices} balances={balances} products={products} refreshKey={dataTick}
                  onNewSale={newSale} onOpenInvoice={setOpenSalesInvoiceId} onChanged={refresh} notify={setNotice}
                  onCustomerAdded={(c) => { setNotice(`Customer ${c.name} (${c.code}) added.`); refresh(); }} />
                <NextStep tab="p_sales" onGo={goProd} note="Sales invoices made?" />
              </div>
            )}

            {prodTab === 'p_gst' && <GstReport refreshKey={dataTick} />}
          </>
        )}

        {module === 'purchase' && (<>
        {/* Summary */}
        {overview && (
          <div className="print:hidden grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Kpi label="Active vendors" value={`${overview.counts.verified_vendors} / ${overview.counts.vendors}`} />
            <Kpi label="Awaiting approval" value={overview.counts.pending_vendor_approvals ?? 0} />
            <Kpi label="Purchase orders" value={overview.counts.purchase_orders} />
            <Kpi label="Deliveries received" value={overview.counts.grns} />
            <Kpi label="Production orders" value={overview.counts.production_orders} />
          </div>
        )}


        {/* STAGE 1 */}
        {tab === 'stage1' && (
          <div className="space-y-5">
          <BuySubNav value={buySec} onChange={goBuy} counts={{
            vendors: `${vendors.filter((v) => v.status === 'ACTIVE').length} active${vendors.some((v) => v.status === 'PENDING_APPROVAL') ? ` · ${vendors.filter((v) => v.status === 'PENDING_APPROVAL').length} to approve` : ''}`,
            orders: `${quotations.filter((q) => q.status === 'DRAFT' || q.status === 'APPROVED').length} quotation(s) open · ${pos.length} PO`,
            bills: `${purchaseEntries.length} bill${purchaseEntries.length === 1 ? '' : 's'}`,
            ...(expiryInfo && (expiryInfo.counts.EXPIRED || expiryInfo.counts.NEAR)
              ? { expiry: [expiryInfo.counts.EXPIRED ? `${expiryInfo.counts.EXPIRED} expired` : '', expiryInfo.counts.NEAR ? `${expiryInfo.counts.NEAR} within 30 days` : ''].filter(Boolean).join(' · ') }
              : {}),
          }} />

          {buySec === 'vendors' && (
            <>
              <Card title="1A. Vendors" help="Register a new vendor. Once the Owner / Manager approves it, the vendor is active.">
                <VendorRegistration vendors={vendors} run={run} openForm={setOpenVendorId} role={role} />
              </Card>
              <BuyNext from="vendors" onGo={goBuy} />
            </>
          )}

          {buySec === 'bills' && (
            <>
              <PurchaseBills refreshKey={dataTick} billTiers={productCosts?.bills} onNew={() => setShowPurchaseEntry(true)} onView={setViewPurchaseId} onEdit={setEditPurchaseId}
                onReturn={(id) => { setPresetReturnEntry(id); goBuy('returns'); }}
                onPay={(vendorId, entryId) => { setPresetPay({ vendorId, entryId }); goBuy('ledger'); }} />
              <ProductCostCompare costs={productCosts} />
              <BuyNext from="bills" onGo={goBuy} />
            </>
          )}

          {buySec === 'returns' && (
            <>
              <PurchaseReturns refreshKey={dataTick} presetEntryId={presetReturnEntry} onView={setViewReturnId}
                onSaved={(r) => { setPresetReturnEntry(null); setNotice(`Purchase return ${r.number} saved – ₹${r.total} debit note to ${r.vendor_name}. Stock and GST credit updated.`); setViewReturnId(r.id); refresh(); }} />
              <BuyNext from="returns" onGo={goBuy} />
            </>
          )}

          {buySec === 'expiry' && <ShortestExpiry refreshKey={dataTick} />}

          {buySec === 'ledger' && (
            <SupplierLedger vendors={vendors} refreshKey={dataTick} presetVendorId={presetPay?.vendorId ?? null} presetEntryId={presetPay?.entryId ?? null}
              onPaid={(p) => { setPresetPay(null); setNotice(`Payment ${p.number} of ₹${p.amount} saved.`); refresh(); }} />
          )}

          {buySec === 'orders' && (
          <>
          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Quotation" help="Step 1: choose the vendor, what to buy and how much. Then approve it and issue the PO.">
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(
                    async () => {
                      await api('/api/quotations', {
                        method: 'POST',
                        body: JSON.stringify({
                          vendor_id: Number(qForm.vendor_id),
                          invoice_type: qForm.invoice_type,
                          lines: [{ product_id: Number(qForm.product_id), qty: Number(qForm.qty) }],
                        }),
                      });
                      setQForm({ vendor_id: '', product_id: '', qty: '', invoice_type: 'CREDIT' });
                    },
                    'Quotation created. Next: press “Approve” on it in the list below.',
                  );
                }}
              >
                <Field label="Vendor" required hint={vendors.some((v) => v.status !== 'ACTIVE') ? 'Only active vendors can be chosen. New vendors appear after approval.' : undefined}>
                  <select className={selectCls} value={qForm.vendor_id} onChange={(e) => setQForm({ ...qForm, vendor_id: e.target.value })} required>
                    <option value="">Choose a vendor…</option>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id} disabled={v.status !== 'ACTIVE'}>{v.name}{v.status === 'ACTIVE' ? '' : ' – waiting for approval'}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Product" required>
                  <select className={selectCls} value={qForm.product_id} onChange={(e) => setQForm({ ...qForm, product_id: e.target.value })} required>
                    <option value="">Choose a product…</option>
                    {products.filter((p) => ['RAW_MATERIAL', 'SPARE_PART'].includes(p.category)).map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({p.sku}) – {nice(p.category)}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Quantity" required hint={(() => { const p = products.find((x) => String(x.id) === qForm.product_id); return p ? `In ${p.unit}. Rate ${rupees(p.standard_cost)} per ${p.unit}.` : undefined; })()}>
                  <Input type="number" min={0.001} value={qForm.qty} onChange={(v) => setQForm({ ...qForm, qty: v })} required />
                </Field>
                <Field label="Invoice Type" required hint="How the supplier will bill this quotation.">
                  <select className={selectCls} value={qForm.invoice_type} onChange={(e) => setQForm({ ...qForm, invoice_type: e.target.value })} required>
                    {INVOICE_TYPES.map((t) => <option key={t.v} value={t.v}>{t.l}</option>)}
                  </select>
                </Field>
                <button type="submit" className="btn-attract"><span className="btn-icon"><FilePlus2 className="h-4 w-4" /></span>Create Quotation</button>
              </form>

              <ListTitle>Quotations</ListTitle>
              <div className="space-y-2">
                {quotations.length === 0 && <Empty>No quotations yet. Fill in the form above to create one.</Empty>}
                {quotations.map((q) => (
                  <div key={q.id} className="flex flex-col gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div><span className="font-semibold">{q.number}</span> · {q.vendor_name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{rupees(q.total_amount)} · {invoiceTypeLabel(q.invoice_type)} · {nice(q.status)}</div>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button onClick={() => setOpenQuotationId(q.id)} title="See the full quotation – rates, GST and vendor details"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <FileText className="h-3.5 w-3.5" /> View
                      </button>
                      {q.status === 'DRAFT' && (
                        <button
                          onClick={() => run(() => api(`/api/quotations/${q.id}/approve`, { method: 'POST', body: JSON.stringify({ approved_by: 'Purchase Head' }) }), `${q.number} approved. Next: press “Issue PO”.`)}
                          className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          Approve
                        </button>
                      )}
                      {q.status === 'APPROVED' && (
                        <button
                          onClick={() => run(() => api('/api/purchase-orders', { method: 'POST', body: JSON.stringify({ quotation_id: q.id }) }), `Purchase order issued from ${q.number}. See it under Purchase Orders. When the vendor’s bill comes, enter it in 1C. Purchase Bill.`)}
                          className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          Issue PO
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            <Card title="Purchase Orders" help="Step 2: turn an approved quotation into a purchase order. View it to print or send to the vendor.">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <Field label="Approved quotation" className="flex-1">
                  <select className={selectCls} value={poQuotationId} onChange={(e) => setPoQuotationId(e.target.value)}>
                    <option value="">{quotations.some((q) => q.status === 'APPROVED') ? 'Choose an approved quotation…' : 'No approved quotation – approve one on the left first'}</option>
                    {quotations.filter((q) => q.status === 'APPROVED').map((q) => (
                      <option key={q.id} value={q.id}>{q.number} – {q.vendor_name} ({rupees(q.total_amount)})</option>
                    ))}
                  </select>
                </Field>
                <button
                  disabled={!poQuotationId}
                  onClick={() => run(async () => { await api('/api/purchase-orders', { method: 'POST', body: JSON.stringify({ quotation_id: Number(poQuotationId) }) }); setPoQuotationId(''); }, 'Purchase order issued. When the vendor’s bill comes, enter it in 1C. Purchase Bill.')}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Issue PO
                </button>
              </div>
              <ListTitle>Purchase orders</ListTitle>
              <div className="space-y-2">
                {pos.length === 0 && <Empty>No purchase orders yet.</Empty>}
                {pos.map((po) => (
                  <div key={po.id} className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-sm">
                    <div className="flex justify-between gap-2">
                      <span><span className="font-semibold">{po.number}</span> · {po.vendor_name}</span>
                      <span className="font-semibold">{rupees(po.total_amount)}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <div className="text-xs text-slate-500 dark:text-slate-400">From quotation {po.quotation_number} · Goods: {nice(po.receipt_status)}</div>
                      <button onClick={() => setViewPoId(po.id)} title="See and print the purchase order"
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <FileText className="h-3.5 w-3.5" /> View
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <BuyNext from="orders" onGo={goBuy} />
          </>
          )}
          </div>
        )}

        {/* STAGE 2 */}
        {tab === 'stage2' && (
          <div className="space-y-5">
            <ReceiveGoods refreshKey={purchaseEntries} onReceived={(g) => run(async () => {}, `${g.number}: goods checked and sent to the warehouse. See the stock in 2B.`)} />
          <div className="grid gap-5 lg:grid-cols-2">
            {grns.length > 0 && (
            <Card title="Earlier deliveries (purchase orders)" help="Deliveries received against purchase orders before Receive Goods was linked to purchase entries.">
              <div className="space-y-2">
                {grns.length === 0 && <Empty>No deliveries received yet.</Empty>}
                {grns.map((g) => (
                  <div key={g.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2"><div><span className="font-semibold">{g.number}</span> · {g.vendor_name} <span className="text-xs text-slate-500 dark:text-slate-400">(PO {g.po_number})</span></div><button type="button" onClick={() => setViewGrnId(g.id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"><FileText className="h-3.5 w-3.5" /> View</button></div>
                    <div className="mt-2 space-y-1.5">
                      {(g.lines || []).map((l: any) => (
                        <div key={l.id} className="flex flex-col gap-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 px-2.5 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
                          <span>
                            <strong>{l.product_name}</strong> → {nice(l.assigned_store)}
                            <span className="block text-slate-500 dark:text-slate-400">Good: {l.accepted_qty} · Damaged: {l.damaged_qty}{l.qc_status === 'PENDING' ? ' · Waiting for quality check' : ''}</span>
                          </span>
                          {l.qc_status === 'PENDING' && (
                            <span className="flex gap-1.5">
                              <button onClick={() => run(() => api(`/api/grn-lines/${l.id}/qc`, { method: 'POST', body: JSON.stringify({ result: 'PASSED' }) }), 'Quality check passed – moved to the store.')} className="rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-700">Pass</button>
                              <button onClick={() => run(() => api(`/api/grn-lines/${l.id}/qc`, { method: 'POST', body: JSON.stringify({ result: 'FAILED' }) }), 'Quality check failed – moved to the damaged items area.')} className="rounded-lg bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-700">Fail</button>
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
            )}

            <Card title="2B. Stock in Each Store" help="How much of each item is in which store right now.">
              <div className="space-y-2">
                {balances.length === 0 && <Empty>No stock yet. Receive a delivery in 2A.</Empty>}
                {balances.map((b) => (
                  <div key={`${b.product_id}-${b.store}`} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <div className="font-semibold">{b.product_name} <span className="text-xs font-normal text-slate-400 dark:text-slate-500">({b.sku})</span></div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{nice(b.store)} · {nice(b.category)}</div>
                    </div>
                    <span className="shrink-0 text-base font-bold text-slate-900 dark:text-slate-100">{b.qty} <span className="text-xs font-medium text-slate-500 dark:text-slate-400">{b.unit}</span></span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
          </div>
        )}

        {/* STAGE 3 */}
        {tab === 'stage3' && (
          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="3A. Production Orders" help="Plan what to make and which raw material it needs. Then send the material to the line.">
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(
                    async () => {
                      await api('/api/production/orders', {
                        method: 'POST',
                        body: JSON.stringify({
                          line_id: Number(moForm.line_id),
                          fg_product_id: Number(moForm.fg_product_id),
                          planned_qty: Number(moForm.planned_qty),
                          materials: [{ product_id: Number(moForm.rm_product_id), required_qty: Number(moForm.rm_qty) }],
                        }),
                      });
                      setMoForm({ line_id: '', fg_product_id: '', planned_qty: '', rm_product_id: '', rm_qty: '' });
                    },
                    'Production order created. Next: press “Send material to line”.',
                  );
                }}
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Product to make" required>
                    <select className={selectCls} value={moForm.fg_product_id} onChange={(e) => setMoForm({ ...moForm, fg_product_id: e.target.value })} required>
                      <option value="">Choose…</option>
                      {products.filter((p) => ['FINISHED_GOOD', 'SEMI_FINISHED'].includes(p.category)).map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="How many to make" required>
                    <Input type="number" min={0.001} value={moForm.planned_qty} onChange={(v) => setMoForm({ ...moForm, planned_qty: v })} required />
                  </Field>
                  <Field label="Production line" required>
                    <select className={selectCls} value={moForm.line_id} onChange={(e) => setMoForm({ ...moForm, line_id: e.target.value })} required>
                      <option value="">Choose…</option>
                      {lines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Raw material needed" required>
                    <select className={selectCls} value={moForm.rm_product_id} onChange={(e) => setMoForm({ ...moForm, rm_product_id: e.target.value })} required>
                      <option value="">Choose…</option>
                      {products.filter((p) => p.category === 'RAW_MATERIAL').map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Raw material quantity" required className="sm:col-span-2"
                    hint={(() => { const p = products.find((x) => String(x.id) === moForm.rm_product_id); return p ? `In ${p.unit}` : undefined; })()}>
                    <Input type="number" min={0.001} value={moForm.rm_qty} onChange={(v) => setMoForm({ ...moForm, rm_qty: v })} required />
                  </Field>
                </div>
                <Btn>Create Production Order</Btn>
              </form>

              <ListTitle>Production orders</ListTitle>
              <div className="space-y-2">
                {orders.length === 0 && <Empty>No production orders yet.</Empty>}
                {orders.map((mo) => (
                  <div key={mo.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span><span className="font-semibold">{mo.number}</span> · {mo.fg_name} × {mo.planned_qty}</span>
                      <Badge color={mo.status === 'COMPLETED' ? 'emerald' : mo.status === 'QC_HOLD' ? 'red' : 'indigo'}>{nice(mo.status)}</Badge>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Line: {mo.line_name}</div>
                    {mo.status === 'PLANNED' && (
                      <button
                        onClick={() => run(() => api(`/api/production/orders/${mo.id}/issue`, { method: 'POST', body: JSON.stringify({}) }), `Raw material sent to ${mo.line_name}. Production is now in progress.`)}
                        className="mt-2 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                      >
                        Send material to line
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </Card>

            <div className="space-y-5">
              <Card title="3B. Quality Check While Making" help="Measure the product at a stage. If it is outside the limits, the order goes on hold.">
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const opt = (v: string) => (v.trim() === '' ? undefined : Number(v));
                    run(
                      async () => {
                        await api(`/api/production/orders/${sfgForm.order_id}/sfg-qc`, {
                          method: 'POST',
                          body: JSON.stringify({
                            stage_name: sfgForm.stage_name,
                            parameter_name: sfgForm.parameter_name,
                            min_spec: opt(sfgForm.min_spec),
                            max_spec: opt(sfgForm.max_spec),
                            measured_value: Number(sfgForm.measured_value),
                            inspector: sfgForm.inspector,
                          }),
                        });
                        setSfgForm({ ...sfgForm, measured_value: '' });
                      },
                      'Quality check saved.',
                    );
                  }}
                >
                  <Field label="Production order" required>
                    <select className={selectCls} value={sfgForm.order_id} onChange={(e) => setSfgForm({ ...sfgForm, order_id: e.target.value })} required>
                      <option value="">{orders.some((o) => ['IN_PROGRESS', 'QC_HOLD'].includes(o.status)) ? 'Choose an order being made…' : 'No order in production – send material to a line in 3A'}</option>
                      {orders.filter((o) => ['IN_PROGRESS', 'QC_HOLD'].includes(o.status)).map((o) => (
                        <option key={o.id} value={o.id}>{o.number} – {o.fg_name} ({nice(o.status)})</option>
                      ))}
                    </select>
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Stage" required><Input value={sfgForm.stage_name} onChange={(v) => setSfgForm({ ...sfgForm, stage_name: v })} placeholder="e.g. Stamping" required /></Field>
                    <Field label="What was measured" required><Input value={sfgForm.parameter_name} onChange={(v) => setSfgForm({ ...sfgForm, parameter_name: v })} placeholder="e.g. Thickness (mm)" required /></Field>
                    <Field label="Lowest allowed" hint="Leave empty for no limit"><Input type="number" min={-1e12} value={sfgForm.min_spec} onChange={(v) => setSfgForm({ ...sfgForm, min_spec: v })} placeholder="e.g. 1.9" /></Field>
                    <Field label="Highest allowed" hint="Leave empty for no limit"><Input type="number" min={-1e12} value={sfgForm.max_spec} onChange={(v) => setSfgForm({ ...sfgForm, max_spec: v })} placeholder="e.g. 2.1" /></Field>
                    <Field label="Measured value" required><Input type="number" min={-1e12} value={sfgForm.measured_value} onChange={(v) => setSfgForm({ ...sfgForm, measured_value: v })} required /></Field>
                    <Field label="Checked by" required><Input value={sfgForm.inspector} onChange={(v) => setSfgForm({ ...sfgForm, inspector: v })} placeholder="Inspector name" required /></Field>
                  </div>
                  <Btn>Save Quality Check</Btn>
                </form>
              </Card>

              <Card title="3C. Finish Production" help="Record how many came out good. Good products move to the finished goods store.">
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      async () => {
                        await api(`/api/production/orders/${fgForm.order_id}/complete`, {
                          method: 'POST',
                          body: JSON.stringify({
                            good_qty: Number(fgForm.good_qty),
                            rejected_qty: Number(fgForm.rejected_qty || 0),
                            standard_code: fgForm.standard_code,
                            inspector: fgForm.inspector,
                          }),
                        });
                        setFgForm({ order_id: '', good_qty: '', rejected_qty: '', standard_code: '', inspector: '' });
                      },
                      'Production finished. Good products are now in the finished goods store.',
                    );
                  }}
                >
                  <Field label="Production order" required>
                    <select className={selectCls} value={fgForm.order_id} onChange={(e) => setFgForm({ ...fgForm, order_id: e.target.value })} required>
                      <option value="">{orders.some((o) => o.status === 'IN_PROGRESS') ? 'Choose the order to finish…' : 'No order in progress'}</option>
                      {orders.filter((o) => o.status === 'IN_PROGRESS').map((o) => (
                        <option key={o.id} value={o.id}>{o.number} – {o.fg_name}</option>
                      ))}
                    </select>
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Good quantity" required><Input type="number" value={fgForm.good_qty} onChange={(v) => setFgForm({ ...fgForm, good_qty: v })} required /></Field>
                    <Field label="Rejected quantity"><Input type="number" value={fgForm.rejected_qty} onChange={(v) => setFgForm({ ...fgForm, rejected_qty: v })} placeholder="0" /></Field>
                    <Field label="Quality standard" required><Input value={fgForm.standard_code} onChange={(v) => setFgForm({ ...fgForm, standard_code: v })} placeholder="e.g. ISO-9001" required /></Field>
                    <Field label="Checked by" required><Input value={fgForm.inspector} onChange={(v) => setFgForm({ ...fgForm, inspector: v })} placeholder="Inspector name" required /></Field>
                  </div>
                  <Btn>Finish & Move to Store</Btn>
                </form>
              </Card>
            </div>
          </div>
        )}

        {/* REPORTS */}
        {tab === 'sales' && (
          <SalesModule customers={customers} invoices={salesInvoices} balances={balances} products={products} refreshKey={dataTick}
            onNewSale={newSale} onOpenInvoice={setOpenSalesInvoiceId} onChanged={refresh} notify={setNotice}
            onCustomerAdded={(c) => { setNotice(`Customer ${c.name} (${c.code}) added.`); refresh(); }} />
        )}

        {tab === 'reports' && <div className="space-y-5"><DailyReport /><StockAdjustRegister code="6B" /></div>}

        {/* STAGE 4 */}
        {tab === 'stage4' && <CurrentStock />}
        </>)}
      </main>
      <footer className="print:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 py-3 text-center text-xs text-slate-500 dark:text-slate-400">
        ERP Suite · Purchase & Production · runs on this computer only (localhost:4000)
      </footer>
      {openQuotationId != null && <QuotationFormModal quotationId={openQuotationId} onClose={() => setOpenQuotationId(null)} />}
      {viewGrnId != null && <GrnView kind="po" id={viewGrnId} onClose={() => setViewGrnId(null)} />}
      {viewPurchaseId != null && (
        <PurchaseEntryView entryId={viewPurchaseId} onClose={() => setViewPurchaseId(null)}
          onEdit={(id) => { setViewPurchaseId(null); setEditPurchaseId(id); }} />
      )}
      {editPurchaseId != null && (
        <PurchaseEntryModal key={editPurchaseId} editId={editPurchaseId} vendors={vendors} products={products} quotations={quotations}
          onProductAdded={(p) => { setNotice(`Product ${p.name} (${p.sku}) added.`); refresh(); }} onClose={() => setEditPurchaseId(null)}
          onSaved={(e) => { setEditPurchaseId(null); setNotice(`Purchase entry ${e.number} updated – net payable ₹${e.net_payable}.`); setViewPurchaseId(e.id); refresh(); }} />
      )}
      {showPurchaseEntry && (
        <PurchaseEntryModal vendors={vendors} products={products} quotations={quotations} onProductAdded={(p) => { setNotice(`Product ${p.name} (${p.sku}) added.`); refresh(); }} onClose={() => setShowPurchaseEntry(false)}
          onSaved={(e) => { setShowPurchaseEntry(false); setNotice(`Purchase entry ${e.number} saved – net payable ₹${e.net_payable}.`); setViewPurchaseId(e.id); refresh(); }} />
      )}
      {showSalesEntry && (
        <SalesEntryModal customers={customers} products={products} balances={balances} gstBill={saleGst} preset={salePreset} onClose={() => { setShowSalesEntry(false); setSalePreset(null); }}
          onCustomerAdded={(c) => { setNotice(`Customer ${c.name} (${c.code}) added.`); refresh(); }}
          onSaved={(s) => { setShowSalesEntry(false); setSalePreset(null); setNotice(`${s.gst_bill ? 'Sales invoice' : 'Sales bill (without GST)'} ${s.number} saved${s.estimate_id ? ' from the estimate' : ''} – net receivable ₹${s.net_receivable}. Stock updated.`); setOpenSalesInvoiceId(s.id); refresh(); }} />
      )}
      {openSalesInvoiceId != null && <SalesInvoiceView invoiceId={openSalesInvoiceId} onClose={() => setOpenSalesInvoiceId(null)} />}
      {viewReturnId != null && <DebitNoteView id={viewReturnId} onClose={() => setViewReturnId(null)} />}
      {viewPoId != null && <PurchaseOrderView id={viewPoId} onClose={() => setViewPoId(null)} />}
      {openVendorId != null && (
        <ApprovalFormModal
          vendorId={openVendorId}
          role={role}
          onClose={() => setOpenVendorId(null)}
          onChanged={(msg) => { setError(null); setNotice(msg); refresh(); }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Plain-English names for the codes stored in the database
// ---------------------------------------------------------------------------
const LABELS: Record<string, string> = {
  DRAFT: 'Draft – needs approval', APPROVED: 'Approved', CONVERTED: 'PO issued', REJECTED: 'Rejected',
  ISSUED: 'Issued', PARTIALLY_RECEIVED: 'Partly received', RECEIVED: 'Received', CANCELLED: 'Cancelled',
  PENDING: 'Not received yet', PARTIAL: 'Partly received',
  RAW_MATERIAL: 'Raw material', SPARE_PART: 'Spare part', SEMI_FINISHED: 'Semi-finished', FINISHED_GOOD: 'Finished product',
  RECEIVING: 'Receiving area', RAW_MATERIAL_STORE: 'Raw material store', SPARE_PARTS_STORE: 'Spare parts store',
  QUARANTINE: 'Waiting for quality check', WIP_LINE: 'On the production line', FINISHED_GOODS_STORE: 'Finished goods store',
  DAMAGED_HOLD: 'Damaged items area',
  PLANNED: 'Planned', IN_PROGRESS: 'In progress', QC_HOLD: 'On hold – quality check failed', COMPLETED: 'Completed',
  PASSED: 'Passed', FAILED: 'Failed', NA: 'Not needed',
  CREDIT: 'Credit', CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer',
};
const nice = (code?: string | null) =>
  !code ? '' : LABELS[code] ?? code.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
const rupees = (n: number | string | null | undefined) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const selectCls = 'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900';

function Card({ title, help, children, className = '' }: { title: string; help?: string; children: React.ReactNode; className?: string }) {
  // "1B. Purchase Order" → code tag "1B" + title "Purchase Order"
  const m = /^(\d+[A-Z])\.\s*(.*)$/.exec(title);
  return (
    <section className={`min-w-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm ${className}`}>
      <header className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-4 py-3 sm:px-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          {m && <span className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-px font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-400">{m[1]}</span>}
          {m ? m[2] : title}
        </h2>
        {help && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{help}</p>}
      </header>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

/** A labelled field: label on top, the control, then an optional hint underneath. */
function Field({ label, hint, required, children, className = '' }: { label: string; hint?: string; required?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">{label}{required && <span className="text-red-600 dark:text-red-400"> *</span>}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{hint}</span>}
    </label>
  );
}

/** Shown when a list has nothing in it yet. */
function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 px-3 py-4 text-center text-sm text-slate-500 dark:text-slate-400">{children}</p>;
}

/** Small heading above a list. */
function ListTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{children}</h3>;
}

function Kpi({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-slate-900 dark:text-slate-100">{value}</div>
    </div>
  );
}

function Input({
  value,
  onChange,
  placeholder,
  type = 'text',
  required = false,
  className = '',
  min,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  required?: boolean;
  className?: string;
  min?: number;
}) {
  return (
    <input
      type={type}
      step="any"
      min={min ?? (type === 'number' ? 0 : undefined)}
      required={required}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={`w-full rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900 ${className}`}
    />
  );
}

function Btn({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <button
      type="submit"
      className={`w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-300 ${className}`}
    >
      {children}
    </button>
  );
}

function Badge({ children, color }: { children: React.ReactNode; color: 'emerald' | 'indigo' | 'red' }) {
  const cls =
    color === 'emerald'
      ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200'
      : color === 'red'
      ? 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200'
      : 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-200';
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${cls}`}>{children}</span>;
}
