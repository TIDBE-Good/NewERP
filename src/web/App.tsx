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
  LogIn,
  ArrowLeft,
  ChevronRight,
  Settings as SettingsIcon,
} from 'lucide-react';

import { ROLE_LABEL, api, getRole, getRoleName, isAdmin, isOwner, needsPin, type AuthStatus } from './api';
import { RoleSwitcher, SignInForm } from './RoleSwitcher';
import { ACCESS_TAB_IDS } from '../shared/access';
import { ExpiryAlertHost } from './ExpiryAlert';
import { AssistantWidget } from './AssistantWidget';
import { NotificationBell } from './NotificationBell';
import { ProductCostCompare, useProductCosts } from './CostLevels';
import {
  BUY_SECTIONS, BuyNext, BuySubNav, DebitNoteView, PurchaseBills, PurchaseOrderView, PurchaseReturns, SupplierLedger, type BuySection,
} from './PurchaseBook';
import { CurrentStock } from './Stock';
import { useTheme } from './theme';
import { SettingsPage, settingsSectionInfo, type SettingsSection } from './Settings';
import { ApprovalFormModal, VendorRegistration } from './VendorOnboarding';
import { QuotationFormModal } from './QuotationForm';
import { INVOICE_TYPES, PurchaseEntryModal, PurchaseEntryView, invoiceTypeLabel } from './PurchaseEntry';
import { ReportsHub } from './ReportsHub';
import { ShortestExpiry, useExpiry } from './Expiry';
import { ManufacturingModule } from './Manufacturing';
import { SalesEntryModal, SalesInvoiceView, type SalePreset } from './Sales';
import { SalesModule } from './SalesBook';
import { GrnView, ReceiveGoods } from './ReceiveGoods';
import { KeyboardSelect } from './KeyboardSelect';
import { topModal } from './arrowNav';
import { backButton, hasEscLayer } from './escBack';

type StageTab = 'stage1' | 'stage2' | 'stage3' | 'stage4' | 'sales' | 'reports' | 'settings';

export default function App() {
  const [tab, setTab] = useState<StageTab>('stage1');
  // the separate "Production" module was removed – forget the old choice
  useEffect(() => { localStorage.removeItem('erp.module'); sessionStorage.removeItem('erp.prodTab'); }, []);
  const { theme, toggle: toggleTheme } = useTheme();
  const [settingsSec, setSettingsSec] = useState<SettingsSection | null>(null); // page open inside the Settings tab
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
  const [roleTick, setRoleTick] = useState(0); // re-draw after the role is switched
  // Owner-only portal auth status
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  async function loadAuth() {
    try {
      const a: AuthStatus = await api('/api/auth/status');
      setAuth(a);
    } catch { /* keep what we had */ }
  }
  useEffect(() => { loadAuth(); }, [roleTick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') loadAuth(); }, 60000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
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
  const [reallocations, setReallocations] = useState<any[]>([]);
  const [returns, setReturns] = useState<any[]>([]);
  const [dataTick, setDataTick] = useState(0); // goes up every time the data is reloaded

  // Always start strictly on Buying → Vendors
  const [buySec, setBuySec] = useState<BuySection>('vendors');
  const goBuy = (s: BuySection) => { setBuySec(s); setError(null); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const [presetReturnEntry, setPresetReturnEntry] = useState<number | null>(null);
  const [presetPay, setPresetPay] = useState<{ vendorId: number; entryId: number } | null>(null);
  const [viewReturnId, setViewReturnId] = useState<number | null>(null);
  const [viewPoId, setViewPoId] = useState<number | null>(null);
  // Product buying cost levels (best / better / average / high) – loaded on Buying › Purchase Bill
  const expiryInfo = useExpiry(tab === 'stage1' ? dataTick : null);
  const productCosts = useProductCosts(tab === 'stage1' && buySec === 'bills' ? dataTick : null);

  async function refresh() {
    loadAuth();
    try {
      const [ov, v, pr, q, po, g, inv, bal, led, re, ret, pe, cu, si] = await Promise.all([
        api('/api/overview'),
        api('/api/vendors'),
        api('/api/products'),
        api('/api/quotations'),
        api('/api/purchase-orders'),
        api('/api/grns'),
        api('/api/invoices'),
        api('/api/stock/balances'),
        api('/api/stock/ledger'),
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

  /** After signing in / out from the top bar or the sign-in page */
  function signedInChanged() {
    setRoleTick((t) => t + 1);
    setError(null);
    const n = getRoleName();
    setNotice(n ? `Now working as ${n} (${ROLE_LABEL[getRole()]}).` : 'Signed out.');
    refresh();
  }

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
  const [qForm, setQForm] = useState({ vendor_id: '', product_id: '', rate: '', invoice_type: 'CREDIT', credit_days: '15' });
  const [showQForm, setShowQForm] = useState(false); // like "Create new vendor": the form opens only when asked for
  const [poQuotationId, setPoQuotationId] = useState('');

  // Stage 2 Forms

  // Stage 3 Forms

  // Stage 4 Forms
  const [realForm, setRealForm] = useState({ product_id: '', from_store: 'WIP_LINE', qty: '', reason: '' });
  const [retForm, setRetForm] = useState({ vendor_id: '', product_id: '', from_store: 'DAMAGED_HOLD', qty: '', unit_rate: '', reason: '' });

  const steps = [
    { id: 'stage1', label: 'Buying', sub: 'Vendors, quotations, POs, bills', icon: ShieldCheck },
    { id: 'stage2', label: 'Receiving goods', sub: 'Check in deliveries, see stock', icon: PackageCheck },
    { id: 'stage3', label: 'Production', sub: 'Manufacturing journal – components used, product made', icon: Factory },
    { id: 'stage4', label: 'Stock control', sub: 'Current stock – updated from purchase entries', icon: RotateCcw },
    { id: 'sales', label: 'Sales', sub: 'Customers, sales invoices, stock to sell', icon: ShoppingCart },
    { id: 'reports', label: 'Reports', sub: 'Purchase & sales ledgers, statements, stock, production, GST, daily work', icon: FileBarChart },
    { id: 'settings', label: 'Settings', sub: 'Staff logins, WhatsApp and other settings', icon: SettingsIcon },
  ] as const;
  // Owner-only portal: Owner signs in with Owner PIN and sees everything
  const pinIn = isOwner();
  const allowed: string[] = pinIn ? ACCESS_TAB_IDS : [];
  const settingsAllowed: SettingsSection[] = pinIn ? ['staff', 'whatsapp'] : [];
  const visibleSteps = steps.filter((s) => (s.id === 'settings' ? settingsAllowed.length > 0 : allowed.includes(s.id)));
  const gated = !pinIn;
  const wasGated = React.useRef(true);
  useEffect(() => {
    if (wasGated.current && !gated) {
      setTab('stage1');
      setBuySec('vendors');
      requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>('nav[aria-label="Buying sections"] button[aria-current="page"]')?.focus();
      });
    }
    wasGated.current = gated;
  }, [gated]);
  useEffect(() => {
    if (gated || tab !== 'stage1' || buySec === 'vendors') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (topModal() || hasEscLayer() || backButton()) return;
      const i = BUY_SECTIONS.findIndex((s) => s.id === buySec);
      if (i > 0) {
        e.preventDefault();
        goBuy(BUY_SECTIONS[i - 1].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gated, tab, buySec]);

  useEffect(() => {
    if (gated || tab !== 'stage1' || buySec !== 'orders' || showQForm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'F6' || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (topModal()) return;
      e.preventDefault();
      setShowQForm(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gated, tab, buySec, showQForm]);
  const visibleKey = visibleSteps.map((s) => s.id).join();
  useEffect(() => {
    if (visibleSteps.length && !visibleSteps.some((s) => s.id === tab)) setTab(visibleSteps[0].id);
  }, [visibleKey, tab]); // eslint-disable-line react-hooks/exhaustive-deps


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
              <ExpiryAlertHost onOpenExpiry={() => { if (visibleSteps.some((s) => s.id === 'stage1')) { setTab('stage1'); goBuy('expiry'); } }} />
              <NotificationBell key={roleTick} />
              <RoleSwitcher auth={auth} onChange={signedInChanged} />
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
            {visibleSteps.map((s) => {
              const Icon = s.icon;
              const active = tab === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => { setTab(s.id); setError(null); if (s.id === 'settings') setSettingsSec(null); }}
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
                  }`}><Icon className="h-3.5 w-3.5" /></span>
                  <span>{s.label}</span>
                </button>
              );
            })}
          </div>
          </div>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {/* Page title */}
        <div className="print:hidden flex flex-wrap items-end justify-between gap-2">
          {!gated && tab === 'settings' && settingsSec && settingsAllowed.includes(settingsSec) ? (
            <div>
              <h1 className="flex flex-wrap items-center gap-1.5 text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-2xl">
                <button type="button" onClick={() => setSettingsSec(null)} className="text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400">Settings</button>
                <ChevronRight className="h-5 w-5 text-slate-400" />
                <span>{settingsSectionInfo(settingsSec).label}</span>
              </h1>
              <p className="text-sm text-slate-500 dark:text-slate-400">{settingsSectionInfo(settingsSec).sub}</p>
            </div>
          ) : (
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-2xl">{gated ? 'Sign in' : steps.find((s) => s.id === tab)?.label}</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">{gated ? 'Sign in to start working.' : steps.find((s) => s.id === tab)?.sub}</p>
          </div>
          )}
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

        {gated ? (
          <div className="mx-auto mt-4 max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-5 flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-md bg-indigo-600 text-white"><LogIn className="h-5 w-5" /></span>
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Owner Portal</h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">Sign in with your name and Owner PIN.</p>
              </div>
            </div>
            <SignInForm key={roleTick} auth={auth} onDone={signedInChanged} />
          </div>
        ) : (<>
        {/* Summary – shown only in Reports */}
        {tab === 'reports' && overview && (
          <div className="print:hidden grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label="Active vendors" value={`${overview.counts.verified_vendors} / ${overview.counts.vendors}`} />
            <Kpi label="Awaiting approval" value={overview.counts.pending_vendor_approvals ?? 0} />
            <Kpi label="Purchase orders" value={overview.counts.purchase_orders} />
            <Kpi label="Deliveries received" value={overview.counts.grns} />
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
              <Card title="Vendors" help="Register a new vendor. Once the Owner approves it, the vendor is active.">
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
                onSaved={(r) => { setPresetReturnEntry(null); setNotice(`Credit note ${r.number} saved – ₹${r.total} of goods returned to ${r.vendor_name}. Stock and GST credit updated.`); setViewReturnId(r.id); refresh(); }} />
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
            <Card title="Quotation" help="Step 1: choose the vendor, what to buy and the P/O rate. Then approve it and issue the PO.">
              {showQForm ? (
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
                          credit_days: qForm.invoice_type === 'CREDIT' ? Number(qForm.credit_days) : null,
                          lines: [{ product_id: Number(qForm.product_id), qty: 1, unit_rate: Number(qForm.rate) }],
                        }),
                      });
                      setQForm({ vendor_id: '', product_id: '', rate: '', invoice_type: 'CREDIT', credit_days: '15' });
                      setShowQForm(false);
                    },
                    'Quotation created. Next: press “Approve” on it in the list below.',
                  );
                }}
              >
                <button type="button" data-esc-back onClick={() => setShowQForm(false)} title="Back to quotation list (Esc)" aria-label="Back to quotation list"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
                  <ArrowLeft className="h-4 w-4" /> Back
                </button>
                <Field label="Vendor" required hint={vendors.some((v) => v.status !== 'ACTIVE') ? 'Only active vendors can be chosen. New vendors appear after approval.' : undefined}>
                  <KeyboardSelect
                    className={selectCls}
                    ariaLabel="Vendor"
                    placeholder="Choose a vendor…"
                    autoFocus
                    value={qForm.vendor_id}
                    onChange={(v) => setQForm({ ...qForm, vendor_id: v })}
                    options={vendors.map((v) => ({
                      value: String(v.id),
                      label: `${v.name}${v.status === 'ACTIVE' ? '' : ' – waiting for approval'}`,
                      disabled: v.status !== 'ACTIVE',
                    }))}
                  />
                </Field>
                <Field label="Product" required>
                  <KeyboardSelect
                    className={selectCls}
                    ariaLabel="Product"
                    placeholder="Choose a product…"
                    value={qForm.product_id}
                    onChange={(v) => setQForm({ ...qForm, product_id: v })}
                    options={products.filter((p) => ['RAW_MATERIAL', 'SPARE_PART'].includes(p.category)).map((p) => ({
                      value: String(p.id),
                      label: `${p.name} (${p.sku}) – ${nice(p.category)}`,
                    }))}
                  />
                </Field>
                <Field label="P/O Rate" required hint={(() => { const p = products.find((x) => String(x.id) === qForm.product_id); return p ? `₹ per ${p.unit}, before GST.${p.standard_cost ? ` Usual rate ${rupees(p.standard_cost)}.` : ''}` : '₹ per unit, before GST.'; })()}>
                  <Input type="number" min={0.01} value={qForm.rate} onChange={(v) => setQForm({ ...qForm, rate: v })} required />
                </Field>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:items-start">
                  <Field label="Invoice Type" required hint="How the supplier will bill this quotation.">
                    <KeyboardSelect
                      className={selectCls}
                      ariaLabel="Invoice Type"
                      placeholder="Select invoice type…"
                      value={qForm.invoice_type}
                      onChange={(v) => setQForm({ ...qForm, invoice_type: v, credit_days: v === 'CREDIT' ? (qForm.credit_days || '15') : '' })}
                      options={INVOICE_TYPES.map((t) => ({ value: t.v, label: t.l }))}
                    />
                  </Field>
                  <Field label="Credit Period (days)" required hint="Required for Credit. Counted from the bill date.">
                    <Input type="number" min={1} max={365} step={1} value={qForm.credit_days} onChange={(v) => setQForm({ ...qForm, credit_days: v.replace(/\D/g, '') })} required={qForm.invoice_type === 'CREDIT'} disabled={qForm.invoice_type !== 'CREDIT'} />
                  </Field>
                </div>
                <div className="flex gap-2">
                  <button type="submit" className="flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700">Save quotation</button>
                  <button type="button" onClick={() => setShowQForm(false)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-sm">Cancel</button>
                </div>
              </form>
              ) : (
                <button type="button" onClick={() => setShowQForm(true)} title="Create new quotation (F6)" className="btn-attract"><span className="btn-icon"><FilePlus2 className="h-4 w-4" /></span>Create new quotation <kbd className="rounded border border-white/40 bg-white/15 px-1.5 py-0.5 text-[11px] font-semibold leading-none">F6</kbd></button>
              )}

              <ListTitle>Quotations</ListTitle>
              <div className="space-y-2">
                {quotations.length === 0 && <Empty>No quotations yet. Press “Create new quotation” above to make one.</Empty>}
                {quotations.map((q) => (
                  <div key={q.id} className="flex flex-col gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div><span className="font-semibold">{q.number}</span> · {q.vendor_name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{rupees(q.total_amount)} · {invoiceTypeLabel(q.invoice_type)}{q.invoice_type === 'CREDIT' && q.credit_days ? ` (${q.credit_days} days)` : ''} · {nice(q.status)}</div>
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
                          onClick={() => run(() => api('/api/purchase-orders', { method: 'POST', body: JSON.stringify({ quotation_id: q.id }) }), `Purchase order issued from ${q.number}. See it under Purchase Orders. When the vendor’s bill comes, enter it in Purchase Bill.`)}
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
                  <KeyboardSelect
                    className={selectCls}
                    ariaLabel="Approved quotation"
                    placeholder="Choose an approved quotation…"
                    emptyText="No approved quotation – approve one on the left first"
                    value={poQuotationId}
                    onChange={setPoQuotationId}
                    options={quotations.filter((q) => q.status === 'APPROVED').map((q) => ({
                      value: String(q.id),
                      label: `${q.number} – ${q.vendor_name} (${rupees(q.total_amount)})`,
                    }))}
                  />
                </Field>
                <button
                  disabled={!poQuotationId}
                  onClick={() => run(async () => { await api('/api/purchase-orders', { method: 'POST', body: JSON.stringify({ quotation_id: Number(poQuotationId) }) }); setPoQuotationId(''); }, 'Purchase order issued. When the vendor’s bill comes, enter it in Purchase Bill.')}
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
            <ReceiveGoods refreshKey={purchaseEntries} onReceived={(g) => run(async () => {}, `${g.number}: goods checked and sent to the warehouse. See the stock in Stock in Each Store.`)} />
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

            <Card title="Stock in Each Store" help="How much of each item is in which store right now.">
              <div className="space-y-2">
                {balances.length === 0 && <Empty>No stock yet. Receive a delivery in Receive Goods.</Empty>}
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

        {/* STAGE 3 – Production (manufacturing journal) */}
        {tab === 'stage3' && (
          <ManufacturingModule products={products} refreshKey={dataTick} onChanged={refresh} notify={setNotice} />
        )}

        {/* REPORTS */}
        {tab === 'sales' && (
          <SalesModule customers={customers} invoices={salesInvoices} balances={balances} products={products} refreshKey={dataTick}
            onNewSale={newSale} onOpenInvoice={setOpenSalesInvoiceId} onChanged={refresh} notify={setNotice}
            onCustomerAdded={(c) => { setNotice(`Customer ${c.name} (${c.code}) added.`); refresh(); }} />
        )}

        {tab === 'reports' && <ReportsHub />}

        {/* STAGE 4 */}
        {tab === 'stage4' && <CurrentStock />}

        {/* SETTINGS – Staff logins (Owner / Admin), WhatsApp settings (anyone given it) */}
        {tab === 'settings' && settingsAllowed.length > 0 && (
          <SettingsPage section={settingsSec} allowed={settingsAllowed} onOpen={(s) => { setSettingsSec(s); setError(null); window.scrollTo({ top: 0, behavior: 'smooth' }); }} notify={setNotice} />
        )}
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
        <PurchaseEntryModal key={editPurchaseId} editId={editPurchaseId} vendors={vendors} products={products} balances={balances} quotations={quotations}
          onProductAdded={(p) => { setNotice(`Product ${p.name} (${p.sku}) added.`); refresh(); }} onClose={() => setEditPurchaseId(null)}
          onSaved={(e) => { setEditPurchaseId(null); setNotice(`Purchase entry ${e.number} updated – net payable ₹${e.net_payable}.`); setViewPurchaseId(e.id); refresh(); }} />
      )}
      {showPurchaseEntry && (
        <PurchaseEntryModal vendors={vendors} products={products} balances={balances} quotations={quotations} onProductAdded={(p) => { setNotice(`Product ${p.name} (${p.sku}) added.`); refresh(); }} onClose={() => setShowPurchaseEntry(false)}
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
      {/* AI chat bubble (bottom-right) – answers only from what this person may see */}
      <AssistantWidget key={`ai-${roleTick}`} signedIn={pinIn} />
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
  return (
    <section className={`min-w-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm ${className}`}>
      <header className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-4 py-3 sm:px-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          {title}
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
  max,
  step,
  disabled = false,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  required?: boolean;
  className?: string;
  min?: number;
  max?: number;
  step?: number | string;
  disabled?: boolean;
}) {
  return (
    <input
      type={type}
      step={step ?? 'any'}
      min={min ?? (type === 'number' ? 0 : undefined)}
      max={max}
      disabled={disabled}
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
