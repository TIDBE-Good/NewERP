import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, KeyRound, ShieldCheck, UserRound } from 'lucide-react';
import { ROLE_LABEL, SWITCH_ROLES, api, getAdminToken, getRole, getRoleName, setAdminToken, setRoleUser, type Role } from './api';

const ROLE_HELP: Record<Role, string> = {
  PURCHASE_MANAGER: 'Create vendors, quotations and purchase entries, and send approved vendors their acceptance.',
  MANAGER: 'Manager approves or rejects the vendors raised by the Purchase Manager.',
  OWNER: 'Owner approves or rejects the vendors raised by the Purchase Manager.',
  ADMIN: 'Admin only: add or remove stock by hand (a reason is mandatory). Needs the Admin PIN.',
};

/**
 * Top-bar "working as" switcher: Purchase Manager, Manager, Owner or Admin.
 * Owner / Manager approve vendor requests. Admin is protected by a PIN that the server checks;
 * only Admin can add or remove stock by hand.
 */
export function RoleSwitcher({ onChange }: { onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<Role>(getRole());
  const [name, setName] = useState(getRoleName(getRole()));
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [pinSet, setPinSet] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const current = getRole();
  const currentName = getRoleName(current);

  // Admin chosen earlier but the Admin session has ended (new browser session / expired) → back to Purchase Manager
  useEffect(() => {
    if (getRole() !== 'ADMIN') return;
    api('/api/admin/status').then((s) => {
      if (!s.signed_in) {
        setAdminToken(null);
        setRoleUser('PURCHASE_MANAGER', getRoleName('PURCHASE_MANAGER') || 'Purchase Manager');
        onChange();
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  const pick = (r: Role) => {
    setRole(r); setName(getRoleName(r)); setErr(null); setPin(''); setPin2('');
    if (r === 'ADMIN') api('/api/admin/status').then((s) => setPinSet(!!s.pin_set)).catch(() => setPinSet(true));
  };

  const apply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) { setErr('Enter your name (at least 2 letters).'); return; }
    setErr(null);
    // leaving Admin → end the Admin session on the server
    if (current === 'ADMIN' && role !== 'ADMIN' && getAdminToken()) {
      await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
      setAdminToken(null);
    }
    if (role === 'ADMIN') {
      if (!/^\d{4,8}$/.test(pin)) { setErr('Enter the Admin PIN (4 to 8 digits).'); return; }
      if (pinSet === false && pin !== pin2) { setErr('The two PINs do not match.'); return; }
      setBusy(true);
      try {
        const r = await api(pinSet === false ? '/api/admin/setup' : '/api/admin/login', { method: 'POST', body: JSON.stringify({ pin, name: name.trim() }) });
        setAdminToken(r.token);
      } catch (ex: any) {
        setErr(ex.message); setBusy(false); return;
      }
      setBusy(false);
    }
    setRoleUser(role, name);
    setPin(''); setPin2('');
    setOpen(false);
    onChange();
  };

  return (
    <div ref={box} className="relative mr-1">
      <button type="button" onClick={() => { setOpen(!open); pick(current); }} title="Change who is working (role)"
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-700 px-2.5 text-sm text-slate-200 hover:bg-slate-800">
        {current === 'PURCHASE_MANAGER' ? <UserRound className="h-4 w-4" /> : current === 'ADMIN' ? <KeyRound className="h-4 w-4 text-indigo-300" /> : <ShieldCheck className="h-4 w-4 text-amber-400" />}
        <span className="hidden md:inline">{currentName || 'Set your name'}</span>
        <span className="text-slate-400">· {ROLE_LABEL[current]}</span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>
      {open && (
        <form onSubmit={apply} className="absolute right-0 z-40 mt-1 w-80 space-y-3 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-800 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Working as</div>
          <div className="grid grid-cols-2 gap-1">
            {SWITCH_ROLES.map((r) => (
              <button key={r} type="button" onClick={() => pick(r)} aria-pressed={role === r}
                className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium ${role === r ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>
                {r === 'ADMIN' && <KeyRound className="h-3.5 w-3.5" />}{ROLE_LABEL[r]}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="text-xs text-slate-500 dark:text-slate-400">Your name *</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus
              className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950" />
          </label>
          {role === 'ADMIN' && (
            <div className="space-y-2 rounded-md border border-indigo-200 bg-indigo-50 p-2.5 dark:border-indigo-900 dark:bg-indigo-950/40">
              {pinSet === false && <p className="text-xs text-indigo-900 dark:text-indigo-200">No Admin PIN yet. Create one now (4–8 digits). Keep it secret – anyone with this PIN can add or remove stock.</p>}
              <label className="block">
                <span className="text-xs text-slate-600 dark:text-slate-300">{pinSet === false ? 'New Admin PIN *' : 'Admin PIN *'}</span>
                <input type="password" inputMode="numeric" autoComplete="off" value={pin} maxLength={8}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 tracking-widest outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950" />
              </label>
              {pinSet === false && (
                <label className="block">
                  <span className="text-xs text-slate-600 dark:text-slate-300">Type the PIN again *</span>
                  <input type="password" inputMode="numeric" autoComplete="off" value={pin2} maxLength={8}
                    onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))}
                    className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 tracking-widest outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950" />
                </label>
              )}
            </div>
          )}
          <p className="text-xs text-slate-500 dark:text-slate-400">{ROLE_HELP[role]}</p>
          {err && <p className="text-xs text-red-600 dark:text-red-400">{err}</p>}
          <button disabled={busy} className="w-full rounded-md bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
            {busy ? 'Checking…' : role === 'ADMIN' ? (pinSet === false ? 'Create PIN & switch' : 'Sign in as Admin') : 'Switch'}
          </button>
        </form>
      )}
    </div>
  );
}
