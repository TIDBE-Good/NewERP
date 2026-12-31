import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, CheckCircle2, Clock, FileText, Printer, ShieldCheck, UserPlus, X, XCircle } from 'lucide-react';
import { api, getPmName, getRoleName, isApprover, ROLE_LABEL, setPmName, type Role } from './api';
import { topModal } from './arrowNav';
import { KeyboardSelect } from './KeyboardSelect';
import { STATES, fullAddress, stateName } from './states';

// ============================================================================
// Shared bits
// ============================================================================
export const STATUS_INFO: Record<string, { label: string; cls: string }> = {
  PENDING_APPROVAL: { label: 'Waiting for Owner approval', cls: 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200' },
  APPROVED: { label: 'Approved – send to vendor', cls: 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-200' },
  REJECTED: { label: 'Rejected', cls: 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200' },
  ACTIVE: { label: 'Active (sent to vendor)', cls: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200' },
};

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS_INFO[status] ?? { label: status, cls: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300' };
  return <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${s.cls}`}>{s.label}</span>;
}


const fmt = (d?: string | null) => (d ? new Date(d.includes('T') ? d : `${d.replace(' ', 'T')}Z`).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

const inputCls = 'w-full rounded border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-sm outline-none focus:border-indigo-500 disabled:bg-slate-100 dark:disabled:bg-slate-800';

function Field({ label, hint, children, wide }: { label: string; hint?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <label className={`block text-xs font-medium text-slate-600 dark:text-slate-400 ${wide ? 'col-span-2' : ''}`}>
      {label}
      <div className="mt-0.5">{children}</div>
      {hint && <span className="font-normal text-slate-400 dark:text-slate-500">{hint}</span>}
    </label>
  );
}

/** Name of the Purchase Manager doing this – recorded on the request (no login yet). */
function PmNameField({ value, onChange, label = 'Your name (Purchase Manager) *' }: { value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <Field label={label}>
      <input value={value} onChange={(e) => onChange(e.target.value)} required minLength={2} placeholder="e.g. Priya Sharma" className={inputCls} />
    </Field>
  );
}

// ============================================================================
// Vendor details form (used for new registration and for resubmitting a rejected vendor)
// ============================================================================
export type RegistrationType = 'OFFICIAL' | 'MANUAL';

export type VendorDraft = {
  registration_type: RegistrationType;
  code: string; name: string; gstin: string; state_code: string; pan: string; contact_person: string; email: string; phone: string;
  address: string; pincode: string; justification: string;
};

export const EMPTY_DRAFT: VendorDraft = {
  registration_type: 'OFFICIAL',
  code: '', name: '', gstin: '', state_code: '27', pan: '', contact_person: '', email: '', phone: '', address: '', pincode: '',
  justification: '',
};

export const REG_TYPE_LABEL: Record<RegistrationType, string> = { OFFICIAL: 'Official', MANUAL: 'Manual entry' };

function draftFrom(v: any, justification = ''): VendorDraft {
  const d: any = { ...EMPTY_DRAFT };
  for (const k of Object.keys(EMPTY_DRAFT)) if (v[k] != null) d[k] = String(v[k]);
  d.justification = justification;
  return d;
}

/** GSTIN format + mod-36 checksum (same rule as the server). ok: null while still typing. */
export function gstinCheck(g: string): { ok: boolean | null; msg: string } {
  if (g.length < 15) return { ok: null, msg: '' };
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return { ok: false, msg: '✗ Not a valid GSTIN format (e.g. 27AABCU9603R1ZN)' };
  const C = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = C.indexOf(g[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  const check = C[(36 - (sum % 36)) % 36];
  if (g[14] !== check) return { ok: false, msg: `✗ GSTIN check digit is wrong – please re-check the number (last character should be ${check})` };
  return { ok: true, msg: `✓ Valid GSTIN · State ${g.slice(0, 2)} · PAN ${g.slice(2, 12)}` };
}

function VendorFields({ d, set, disabled, autoFocus }: { d: VendorDraft; set: (d: VendorDraft) => void; disabled?: boolean; autoFocus?: boolean }) {
  const f = (k: keyof VendorDraft) => ({ value: d[k], disabled, onChange: (e: React.ChangeEvent<any>) => set({ ...d, [k]: e.target.value }), className: inputCls });
  const official = d.registration_type === 'OFFICIAL';
  const req = (label: string, needed: boolean) => (needed ? `${label} *` : `${label} (optional)`);
  return (
    <div className="grid grid-cols-2 gap-2">
      {/* Registration type */}
      <div className="col-span-2">
        <div className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-400">Registration type *</div>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Registration type">
          {([
            { t: 'OFFICIAL', title: 'Official', sub: 'GSTIN and PIN code required (PAN and state are filled from the GSTIN)' },
            { t: 'MANUAL', title: 'Manual entry', sub: 'Company name, phone, address, state and PIN code required' },
          ] as const).map((o, idx) => {
            const on = d.registration_type === o.t;
            return (
              <button key={o.t} type="button" role="radio" aria-checked={on} disabled={disabled} autoFocus={autoFocus && idx === 0}
                onClick={() => set(o.t === 'MANUAL'
                  ? { ...d, registration_type: o.t, gstin: '', pan: d.gstin.length >= 12 && d.pan === d.gstin.slice(2, 12) ? '' : d.pan }
                  : { ...d, registration_type: o.t })}
                className={`rounded-lg border px-3 py-2 text-left transition ${on ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 ring-1 ring-indigo-600' : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
                <div className={`flex items-center gap-2 text-sm font-semibold ${on ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-800 dark:text-slate-200'}`}>
                  <span className={`inline-block h-3.5 w-3.5 rounded-full border-2 ${on ? 'border-indigo-600 bg-indigo-600 shadow-[inset_0_0_0_2px_white]' : 'border-slate-400 dark:border-slate-600'}`} />
                  {o.title}
                </div>
                <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{o.sub}</div>
              </button>
            );
          })}
        </div>
      </div>

      <Field label="Company name *" hint="Vendor code is given automatically (VEND-###)"><input {...f('name')} placeholder={official ? 'Registered business name' : 'Name of shop / company'} required /></Field>
      {official && (
        <Field label="GSTIN *">
          <input {...f('gstin')} placeholder="27AABCU9603R1ZN" maxLength={15} required minLength={15}
            ref={(el) => { if (el) el.setCustomValidity(d.gstin && gstinCheck(d.gstin).ok === false ? gstinCheck(d.gstin).msg : ''); }}
            onChange={(e) => { const g = e.target.value.toUpperCase().replace(/\s/g, ''); set({ ...d, gstin: g, state_code: /^[0-9]{2}/.test(g) ? g.slice(0, 2) : d.state_code, pan: g.length >= 12 ? g.slice(2, 12) : d.pan }); }} />
          {d.gstin && (() => { const c = gstinCheck(d.gstin); return c.ok === null ? <span className="text-xs text-slate-400 dark:text-slate-500">{15 - d.gstin.length} more characters</span> : <span className={`text-xs font-medium ${c.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-600 dark:text-red-400'}`}>{c.msg}</span>; })()}
        </Field>
      )}
      <Field label="State *" hint={official ? 'Filled from the GSTIN (you can change it)' : undefined}>
        <KeyboardSelect
          className={inputCls}
          ariaLabel="State"
          placeholder="Select state…"
          disabled={disabled}
          searchable
          value={d.state_code}
          onChange={(v) => set({ ...d, state_code: v })}
          options={[
            ...STATES.map((s) => ({ value: s.code, label: s.name })),
            ...(d.state_code && !stateName(d.state_code) ? [{ value: d.state_code, label: `State code ${d.state_code}` }] : []),
          ]}
        />
      </Field>
      <Field label={req('PAN', false)} hint={official ? 'Filled from the GSTIN' : 'If the vendor has one'}><input {...f('pan')} placeholder="AABCU9603R" maxLength={10} /></Field>
      <Field label="Contact person"><input {...f('contact_person')} /></Field>
      <Field label="Email" hint="Acceptance can be emailed here"><input {...f('email')} type="email" /></Field>
      <Field label={official ? 'Phone / WhatsApp' : 'Phone / WhatsApp *'}><input {...f('phone')} placeholder="+91-98…" required={!official} /></Field>
      <Field label={official ? 'Address' : 'Address *'} wide><input {...f('address')} required={!official} /></Field>
      <Field label="PIN code *">
        <input {...f('pincode')} onChange={(e) => set({ ...d, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })}
          placeholder="e.g. 411001" inputMode="numeric" pattern="[1-9][0-9]{5}" title="6-digit PIN code" maxLength={6} required />
      </Field>
      <Field label="Why do we need this vendor? *" hint="The manager reads this on the approval form" wide>
        <textarea
          {...f('justification')}
          rows={2}
          required
          onKeyDown={(e) => {
            if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
            const ta = e.currentTarget;
            const form = ta.form;
            const focusSubmit = () => {
              const btn = form?.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])');
              if (!btn || btn.disabled) return;
              e.preventDefault();
              btn.focus();
            };
            const focusPrev = () => {
              const fields = [...(form?.querySelectorAll<HTMLElement>('input, select, textarea') ?? [])]
                .filter((el) => !(el as HTMLInputElement).disabled);
              const idx = fields.indexOf(ta);
              const prev = idx > 0 ? fields[idx - 1] : null;
              if (!prev) return;
              e.preventDefault();
              prev.focus();
              if (prev instanceof HTMLInputElement) {
                try { prev.select(); } catch { /* ignore */ }
              }
            };

            if (e.key === 'Enter' && !e.shiftKey) {
              focusSubmit();
              return;
            }
            if (e.shiftKey) return;

            const val = ta.value;
            const s = ta.selectionStart ?? 0;
            const end = ta.selectionEnd ?? 0;
            const allSelected = s === 0 && end === val.length;
            if (e.key === 'ArrowDown' && !val.slice(end).includes('\n')) focusSubmit();
            else if (e.key === 'ArrowRight' && (allSelected || (s === val.length && end === val.length))) focusSubmit();
            else if (e.key === 'ArrowUp' && !val.slice(0, s).includes('\n')) focusPrev();
            else if (e.key === 'ArrowLeft' && (allSelected || (s === 0 && end === 0))) focusPrev();
          }}
        />
      </Field>
    </div>
  );
}

// ============================================================================
// 1A card: registration + vendor list + approvals waiting
// ============================================================================
export function VendorRegistration({
  vendors, run, openForm, role = 'PURCHASE_MANAGER',
}: {
  role?: Role;
  vendors: any[];
  run: (fn: () => Promise<void>, msg: string) => Promise<void>;
  openForm: (vendorId: number) => void;
}) {
  const [draft, setDraft] = useState<VendorDraft>(EMPTY_DRAFT);
  const [showForm, setShowForm] = useState(false);
  const [pmName, setPmNameState] = useState(getPmName());
  const approver = isApprover(role);
  // Owner has full access: approves AND can register vendors like the Purchase Manager
  const canRegister = !approver || role === 'OWNER';

  useEffect(() => {
    if (!canRegister || showForm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'F5' || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (topModal()) return;
      e.preventDefault();
      setShowForm(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canRegister, showForm]);

  return (
    <div className="space-y-4">
      {/* Registration (Purchase Manager, and the Owner) */}
      {!canRegister ? null : showForm ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                if (role !== 'OWNER') setPmName(pmName); // Owner: name comes from the Owner sign-in
                const form = await api('/api/vendors', { method: 'POST', body: JSON.stringify(draft) });
                setDraft(EMPTY_DRAFT);
                setShowForm(false);
                openForm(form.vendor.id);
              }, 'Vendor submitted. The approval form has been sent to the Owner.');
            }}
            className="space-y-3"
          >
            <button type="button" data-esc-back onClick={() => setShowForm(false)} title="Back to vendor list (Esc)" aria-label="Back to vendor list"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
              <ArrowLeft className="h-4 w-4" /> Back
            </button>
            {role !== 'OWNER' && <PmNameField value={pmName} onChange={setPmNameState} />}
            <VendorFields d={draft} set={setDraft} autoFocus={role === 'OWNER'} />
            <div className="flex gap-2">
              <button className="flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700">Submit for Owner approval</button>
              <button type="button" onClick={() => setShowForm(false)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-sm">Cancel</button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">The request goes to the Owner for approval. The vendor cannot be used for quotations, purchase orders or invoices until the Owner approves it.</p>
          </form>
      ) : (
        <button type="button" onClick={() => setShowForm(true)} title="Create new vendor (F5)" className="btn-attract"><span className="btn-icon"><UserPlus className="h-4 w-4" /></span>Create new vendor <kbd className="rounded border border-white/40 bg-white/15 px-1.5 py-0.5 text-[11px] font-semibold leading-none">F5</kbd></button>
      )}

      {/* Vendor list */}
      <div className="space-y-2">
        {vendors.map((v) => (
          <div key={v.id} className="flex items-center justify-between gap-2 rounded border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs">
            <div className="min-w-0">
              <span className="font-semibold">{v.name}</span> <span className="text-slate-400 dark:text-slate-500">({v.code})</span>
              {v.registration_type === 'MANUAL' && <span className="ml-1.5 rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-600 dark:text-slate-400">Manual entry</span>}
              <div className="text-slate-500 dark:text-slate-400">GSTIN: {v.gstin || 'Unregistered'} • {stateName(v.state_code) || `State ${v.state_code}`}</div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <StatusBadge status={v.status} />
              {approver && v.status === 'PENDING_APPROVAL' ? (
                <button onClick={() => openForm(v.id)} className="inline-flex items-center gap-1 rounded bg-amber-500 px-2 py-1 font-semibold text-white hover:bg-amber-600" title="Approve or reject this vendor">
                  <ShieldCheck className="h-3.5 w-3.5" /> Review
                </button>
              ) : (
                <button onClick={() => openForm(v.id)} className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800" title="Open approval form">
                  <FileText className="h-3.5 w-3.5" /> Form
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// The approval form (modal, printable)
// ============================================================================
export function ApprovalFormModal({
  vendorId, onClose, onChanged, role = 'PURCHASE_MANAGER',
}: {
  role?: Role;
  vendorId: number;
  onClose: () => void;
  onChanged: (msg: string) => void;
}) {
  const [form, setForm] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pmName, setPmNameState] = useState(getPmName());
  const [editDraft, setEditDraft] = useState<VendorDraft | null>(null);
  const approver = isApprover(role);
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [remarks, setRemarks] = useState('');

  async function load() {
    try {
      const f = await api(`/api/vendors/${vendorId}/approval-form`);
      setForm(f);
    } catch (e: any) { setErr(e.message); }
  }
  useEffect(() => { load(); }, [vendorId]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  async function act(fn: () => Promise<any>, msg: string, asApprover = false) {
    setBusy(true); setErr(null);
    try {
      if (asApprover) {
        if (getRoleName().length < 2) throw new Error(`Set your name (${ROLE_LABEL[role]}) in the top bar first.`);
      } else {
        if (role !== 'OWNER' && pmName.trim().length < 2) throw new Error('Enter your name (Purchase Manager) first.');
        if (role !== 'OWNER') setPmName(pmName); // Owner: name comes from the Owner sign-in
      }
      const f = await fn();
      setForm(f);
      setEditDraft(null);
      onChanged(msg);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  const v = form?.vendor;
  const req = form?.request;

  const step = !v ? 0 : v.status === 'ACTIVE' || v.status === 'APPROVED' ? 2 : 1;

  return createPortal(
    <div className="print-area fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 print:static print:bg-white dark:print:bg-slate-900 print:p-0" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="my-6 w-full max-w-3xl rounded-xl bg-white dark:bg-slate-900 shadow-xl print:my-0 print:shadow-none">
        {/* Title bar */}
        <div className="flex items-start justify-between border-b border-slate-200 dark:border-slate-800 px-6 py-4">
          <div>
            <div className="flex items-center gap-2 text-lg font-bold text-slate-900 dark:text-slate-100"><ShieldCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400" /> Vendor Approval Form</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">{req ? `Request ${req.number} · submitted ${fmt(req.requested_at)} by ${req.requested_by} (${ROLE_LABEL[req.requested_role as Role] ?? req.requested_role})` : v ? `${v.name} (${v.code})` : 'Loading…'}</div>
          </div>
          <div className="no-print flex items-center gap-2">
            <button onClick={() => window.print()} className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-sm hover:bg-slate-50 dark:hover:bg-slate-800"><Printer className="h-4 w-4" /> Print</button>
            <button onClick={onClose} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>

        {err && <div className="no-print mx-6 mt-4 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-800 dark:text-red-200">{err}</div>}

        {v && !req && (
          <div className="space-y-3 px-6 py-5 text-sm">
            <div className="flex items-center gap-2"><span className="text-slate-500 dark:text-slate-400">Current status:</span> <StatusBadge status={v.status} /></div>
            <p className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-slate-600 dark:text-slate-400">This vendor was {v.status === 'ACTIVE' ? `verified${v.verified_by ? ` by ${v.verified_by}` : ''} on ${fmt(v.verified_at)}` : 'added'} before the approval process was introduced, so there is no approval request on record.</p>
            <p className="text-slate-600 dark:text-slate-400">GSTIN: {v.gstin || 'Unregistered'} · {stateName(v.state_code) || `State ${v.state_code}`} · {v.email || v.phone || 'no contact'}</p>
          </div>
        )}
        {v && req && (
          <div className="space-y-5 px-6 py-5">
            {/* Progress */}
            <ol className="grid grid-cols-2 gap-2 text-xs">
              {[
                { n: 1, t: 'Submitted by Purchase Manager', done: true },
                { n: 2, t: v.status === 'REJECTED' ? 'Rejected by Owner' : 'Approved by Owner → Active', done: step >= 2, bad: v.status === 'REJECTED' },
              ].map((s) => (
                <li key={s.n} className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${s.bad ? 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200' : s.done ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200' : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400'}`}>
                  {s.bad ? <XCircle className="h-4 w-4 shrink-0" /> : s.done ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <Clock className="h-4 w-4 shrink-0" />}
                  <span>{s.n}. {s.t}</span>
                </li>
              ))}
            </ol>
            <div className="flex items-center gap-2 text-sm"><span className="text-slate-500 dark:text-slate-400">Current status:</span> <StatusBadge status={v.status} /></div>

            {/* Vendor details (or edit for resubmission) */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">A. Vendor details</h3>
              {editDraft ? (
                <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); act(() => api(`/api/vendors/${v.id}/resubmit`, { method: 'PUT', body: JSON.stringify(editDraft) }), 'Corrected vendor resubmitted for approval.'); }}>
                  {role !== 'OWNER' && <PmNameField value={pmName} onChange={setPmNameState} />}
                  <VendorFields d={editDraft} set={setEditDraft} />
                  <div className="flex gap-2">
                    <button disabled={busy} className="flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">Resubmit for approval</button>
                    <button type="button" onClick={() => setEditDraft(null)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-sm">Cancel</button>
                  </div>
                </form>
              ) : (
                <table className="w-full text-sm">
                  <tbody className="[&_td]:border [&_td]:border-slate-200 [&_td]:px-2 [&_td]:py-1">
                    {[
                      ['Registration type', REG_TYPE_LABEL[v.registration_type as RegistrationType] ?? v.registration_type, 'Supplier status', v.gstin ? 'GST registered' : 'Unregistered'],
                      ['Vendor code', v.code, 'Vendor name', v.name],
                      ['GSTIN', v.gstin || 'Unregistered', 'State code', v.state_code],
                      ['PAN', v.pan || '—', 'Contact person', v.contact_person || '—'],
                      ['Email', v.email || '—', 'Phone', v.phone || '—'],
                    ].map((r, i) => (
                      <tr key={i}><td className="w-32 bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 dark:text-slate-400">{r[0]}</td><td>{r[1]}</td><td className="w-32 bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 dark:text-slate-400">{r[2]}</td><td>{r[3]}</td></tr>
                    ))}
                    <tr><td className="bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 dark:text-slate-400">Address</td><td colSpan={3}>{fullAddress(v) || '—'}</td></tr>
                  </tbody>
                </table>
              )}
            </section>

            <section>
              <h3 className="mb-1 text-sm font-semibold text-slate-900 dark:text-slate-100">B. Reason for registration</h3>
              <p className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-sm">{req.justification}</p>
            </section>

            {/* Owner decision */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">C. Official approval – Owner</h3>
              {req.status === 'PENDING' && approver ? (
                <div className="no-print space-y-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-sm">
                  <div className="font-medium text-amber-900 dark:text-amber-200">Your decision as {ROLE_LABEL[role]} ({getRoleName() || 'set your name in the top bar'})</div>
                  <div className="space-y-1">
                    <div className="text-xs text-slate-600 dark:text-slate-400">Tick every check before approving:</div>
                    {form.checklist_items.map((i: any) => (
                      <label key={i.key} className="flex items-start gap-2 text-sm">
                        <input type="checkbox" className="mt-0.5" checked={!!checks[i.key]} onChange={(e) => setChecks({ ...checks, [i.key]: e.target.checked })} />
                        <span>{i.label}</span>
                      </label>
                    ))}
                    <button type="button" onClick={() => setChecks(Object.fromEntries(form.checklist_items.map((i: any) => [i.key, true])))} className="text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:underline">Tick all</button>
                  </div>
                  <Field label="Remarks (required to reject)">
                    <textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2} maxLength={500} className={inputCls} placeholder="e.g. GST certificate checked" />
                  </Field>
                  <div className="flex gap-2">
                    <button disabled={busy}
                      onClick={() => act(() => api(`/api/vendors/${v.id}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'APPROVE', remarks, checklist: checks }) }), `${v.name} approved – the vendor is now active. Inform the vendor yourself (call, email or letter).`, true)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 font-medium text-white hover:bg-emerald-700 disabled:opacity-50">
                      <CheckCircle2 className="h-4 w-4" /> Approve
                    </button>
                    <button disabled={busy}
                      onClick={() => act(() => api(`/api/vendors/${v.id}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'REJECT', remarks, checklist: checks }) }), `${v.name} rejected. The Purchase Manager will see your reason.`, true)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50">
                      <XCircle className="h-4 w-4" /> Reject
                    </button>
                  </div>
                </div>
              ) : req.status === 'PENDING' ? (
                <p className="rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
                  Sent to the Owner for approval. They switch to their role in the top bar and approve or reject it here. Once approved, the vendor becomes active and can be used. Inform the vendor yourself.
                </p>
              ) : (
                <div className={`rounded-lg border p-3 text-sm ${req.status === 'APPROVED' ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40' : 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40'}`}>
                  <div className="font-semibold">{req.status === 'APPROVED' ? 'APPROVED' : 'REJECTED'} by {req.decided_by} ({ROLE_LABEL[req.decided_role as Role] ?? req.decided_role}) on {fmt(req.decided_at)}</div>
                  {req.remarks && <div className="mt-1">Remarks: {req.remarks}</div>}
                  {req.checklist && (
                    <ul className="mt-2 space-y-0.5 text-xs">
                      {form.checklist_items.map((i: any) => <li key={i.key}>{req.checklist[i.key] ? '☑' : '☐'} {i.label}</li>)}
                    </ul>
                  )}
                  {req.status === 'REJECTED' && !editDraft && (!approver || role === 'OWNER') && (
                    <button onClick={() => setEditDraft(draftFrom(v, req.justification))} className="no-print mt-3 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700">Correct details & resubmit</button>
                  )}
                </div>
              )}
            </section>

            {/* History */}
            {(form.history.length > 0 || form.trail.length > 0) && (
              <section>
                <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">D. History</h3>
                {form.history.map((h: any) => (
                  <div key={h.id} className="mb-1 rounded border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs">
                    <strong>{h.number}</strong> – {h.status} {h.decided_by ? `by ${h.decided_by} on ${fmt(h.decided_at)}` : ''}{h.remarks ? `: ${h.remarks}` : ''}
                  </div>
                ))}
                <ul className="space-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {form.trail.map((t: any) => <li key={t.id}><span className="text-slate-400 dark:text-slate-500">{fmt(t.created_at)}</span> – {t.summary}</li>)}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
