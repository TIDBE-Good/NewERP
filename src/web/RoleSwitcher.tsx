import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, LogIn, LogOut, ShieldCheck } from 'lucide-react';
import {
  api, getAdminToken, getRoleName, isOwner, setAdminToken, setRoleUser,
  type AuthStatus,
} from './api';

/** Who is signed in right now (Owner with the Owner PIN). */
export function signedIn(_auth: AuthStatus | null): boolean {
  return isOwner();
}

/** Plain POST without the old sign-in headers */
async function post(url: string, body: unknown) {
  const x = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await x.json().catch(() => ({}));
  if (!x.ok) throw new Error(d?.error?.message || `Sign-in failed (${x.status})`);
  return d;
}

/** End the current Owner PIN session. */
async function endCurrent() {
  if (getAdminToken()) {
    await api('/api/owner/logout', { method: 'POST' }).catch(() => {});
    setAdminToken(null);
  }
}

/** Owner sign-in form: used in the top-bar menu and on the "please sign in" page. */
export function SignInForm({ onDone, autoFocus = true }: { auth?: AuthStatus | null; onDone: () => void; autoFocus?: boolean }) {
  const [name, setName] = useState(getRoleName('OWNER'));
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [pinSet, setPinSet] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setPinSet(null);
    api('/api/owner/status').then((s) => setPinSet(!!s.pin_set)).catch(() => setPinSet(true));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (name.trim().length < 2) { setErr('Enter your name (at least 2 letters).'); return; }
    if (!/^\d{4,8}$/.test(pin)) { setErr('Enter the Owner PIN (4 to 8 digits).'); return; }
    if (pinSet === false && pin !== pin2) { setErr('The two PINs do not match.'); return; }
    setBusy(true);
    try {
      const r = await post(`/api/owner/${pinSet === false ? 'setup' : 'login'}`, { pin, name: name.trim() });
      await endCurrent();
      setAdminToken(r.token);
      setRoleUser('OWNER', name);
      setPin(''); setPin2('');
      onDone();
    } catch (ex: any) { setErr(ex.message); } finally { setBusy(false); }
  };

  const input = 'mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950';

  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      <label className="block">
        <span className="text-xs text-slate-500 dark:text-slate-400">Your name *</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus={autoFocus} className={input} />
      </label>
      <div className="space-y-2 rounded-md border border-indigo-200 bg-indigo-50 p-2.5 dark:border-indigo-900 dark:bg-indigo-950/40">
        {pinSet === false && <p className="text-xs text-indigo-900 dark:text-indigo-200">No Owner PIN yet. Create one now (4–8 digits) and keep it secret.</p>}
        <label className="block">
          <span className="text-xs text-slate-600 dark:text-slate-300">{pinSet === false ? 'New Owner PIN *' : 'Owner PIN *'}</span>
          <input type="password" inputMode="numeric" autoComplete="off" value={pin} maxLength={8} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} className={`${input} tracking-widest`} />
        </label>
        {pinSet === false && (
          <label className="block">
            <span className="text-xs text-slate-600 dark:text-slate-300">Type the PIN again *</span>
            <input type="password" inputMode="numeric" autoComplete="off" value={pin2} maxLength={8} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} className={`${input} tracking-widest`} />
          </label>
        )}
      </div>
      <p className="text-xs text-slate-500 dark:text-slate-400">Owner has full access to everything. Needs the Owner PIN.</p>
      {err && <p role="alert" className="text-xs font-medium text-amber-700 dark:text-amber-400">{err}</p>}
      <button disabled={busy} className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
        <LogIn className="h-4 w-4" />
        {busy ? 'Checking…' : pinSet === false ? 'Create PIN & sign in' : 'Sign in as Owner'}
      </button>
    </form>
  );
}

/** Sign out Owner. */
export async function signOut() {
  await endCurrent();
  setRoleUser('OWNER', '');
}

/** Top-bar Owner menu: shows signed-in Owner, lets them sign in or sign out. */
export function RoleSwitcher({ auth, onChange }: { auth: AuthStatus | null; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const isIn = signedIn(auth);
  const currentName = isIn ? getRoleName('OWNER') : '';

  useEffect(() => {
    api('/api/owner/status').then((s) => {
      if (!s.signed_in && getAdminToken()) {
        setAdminToken(null);
        setRoleUser('OWNER', '');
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

  const out = async () => { setOpen(false); await signOut(); onChange(); };

  return (
    <div ref={box} className="relative mr-1">
      <button type="button" onClick={() => setOpen(!open)} title={isIn ? 'Owner portal – sign out or switch Owner name' : 'Sign in as Owner'}
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-700 px-2.5 text-sm text-slate-200 hover:bg-slate-800">
        {!isIn ? <LogIn className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4 text-indigo-300" />}
        {isIn ? (
          <>
            <span className="hidden md:inline">{currentName}</span>
            <span className="text-slate-400">· Owner</span>
          </>
        ) : <span>Sign in</span>}
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>
      {open && (
        <div data-esc-layer className="absolute right-0 z-40 mt-1 w-72 space-y-3 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-800 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
          {isIn ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-2.5 py-2 dark:bg-slate-800/60">
              <div className="min-w-0">
                <div className="truncate font-medium">{currentName}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Owner</div>
              </div>
              <button type="button" onClick={out} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-white dark:border-slate-600 dark:hover:bg-slate-800">
                <LogOut className="h-3.5 w-3.5" /> Sign out
              </button>
            </div>
          ) : (
            <>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Owner sign in</div>
              <SignInForm auth={auth} onDone={() => { setOpen(false); onChange(); }} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
