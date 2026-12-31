import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Pencil, Plus, Power, Search, Trash2, UserPlus, UsersRound, Wand2, X } from 'lucide-react';
import { ACCESS_TABS, STAFF_ROLES, type AccessTab, type StaffRole } from '../shared/access';
import { ROLE_LABEL, api, type StaffUser } from './api';
import { KeyboardSelect } from './KeyboardSelect';

const ALL_TABS = ACCESS_TABS.map((t) => t.id) as AccessTab[];
const tabLabel = (id: string) => ACCESS_TABS.find((t) => t.id === id)?.label ?? id;
const when = (s: string | null) => (s ? new Date(`${s.replace(' ', 'T')}Z`).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Never');

function makePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const a = new Uint32Array(10);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => chars[n % chars.length]).join('');
}
const usernameFrom = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 32);

type Form = { id?: number; name: string; username: string; password: string; role: StaffRole; tabs: AccessTab[]; active: boolean };
const blank = (): Form => ({ name: '', username: '', password: makePassword(), role: 'PURCHASE_MANAGER', tabs: [...ALL_TABS], active: true });

const ctl = 'w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:border-slate-700 dark:bg-slate-900 dark:focus:ring-indigo-900';
const btn = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800';
const primary = 'inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50';

/** Owner / Admin: give each employee a login (username + password), a role, and the tabs they may open. */
export function StaffLogins({ notify }: { notify: (m: string) => void }) {
  const [users, setUsers] = useState<StaffUser[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [handOver, setHandOver] = useState<{ name: string; username: string; password: string } | null>(null);
  const [deleting, setDeleting] = useState<StaffUser | null>(null);
  const [q, setQ] = useState('');

  const load = () => api<StaffUser[]>('/api/users').then((u) => { setUsers(u); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (users ?? []).filter((u) => !n || [u.name, u.username, ROLE_LABEL[u.role]].some((v) => v.toLowerCase().includes(n)));
  }, [users, q]);

  const toggleActive = async (u: StaffUser) => {
    try {
      await api(`/api/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ active: !u.active }) });
      notify(u.active ? `${u.name}'s login is turned off – they are signed out and cannot sign in.` : `${u.name}'s login is turned on again.`);
      load();
    } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="space-y-5">
      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4 dark:border-slate-800 dark:bg-slate-800/50">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-md bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"><UsersRound className="h-5 w-5" /></span>
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Staff logins</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">{users ? `${users.length} login${users.length === 1 ? '' : 's'} · ${users.filter((u) => u.active).length} on` : 'Loading…'}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="relative block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input className={`${ctl} w-52 pl-8`} placeholder="Name, username, role…" value={q} onChange={(e) => setQ(e.target.value)} />
            </span>
            <button type="button" className={primary} onClick={() => { setErr(null); setForm(blank()); }}><UserPlus className="h-4 w-4" /> Add login</button>
          </div>
        </header>

        {err && !form && <p className="mx-5 mt-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{err}</p>}

        <div className="p-5">
          {users && users.length === 0 && (
            <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-slate-300 px-4 py-10 text-center dark:border-slate-700">
              <UsersRound className="h-8 w-8 text-slate-400" />
              <p className="text-sm text-slate-600 dark:text-slate-400">No staff logins yet.</p>
              <button type="button" className={primary} onClick={() => setForm(blank())}><Plus className="h-4 w-4" /> Add the first login</button>
            </div>
          )}
          {users && users.length > 0 && list.length === 0 && <p className="py-8 text-center text-sm text-slate-500">Nothing matches the search.</p>}
          {list.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
              <table className="w-full min-w-[860px] text-sm">
                <thead>
                  <tr className="bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
                    <th className="px-3 py-2 font-semibold">Employee</th>
                    <th className="px-3 py-2 font-semibold">Username</th>
                    <th className="px-3 py-2 font-semibold">Role</th>
                    <th className="px-3 py-2 font-semibold">Can open</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                    <th className="px-3 py-2 font-semibold">Last sign-in</th>
                    <th className="px-3 py-2 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((u) => (
                    <tr key={u.id} className={`border-t border-slate-100 align-top dark:border-slate-800 ${u.active ? '' : 'opacity-60'}`}>
                      <td className="px-3 py-2.5 font-medium text-slate-900 dark:text-slate-100">{u.name}</td>
                      <td className="px-3 py-2.5 font-mono text-[13px] text-slate-700 dark:text-slate-300">{u.username}</td>
                      <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300">{ROLE_LABEL[u.role]}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex max-w-[280px] flex-wrap gap-1">
                          {u.tabs.length === ALL_TABS.length
                            ? <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">All tabs</span>
                            : u.tabs.map((t) => <span key={t} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">{tabLabel(t)}</span>)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        {u.active
                          ? <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"><span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />On</span>
                          : <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />Off</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-600 dark:text-slate-400">{when(u.last_login_at)}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex justify-end gap-1">
                          <button type="button" title="Edit name, username, role, tabs or password" onClick={() => { setErr(null); setForm({ id: u.id, name: u.name, username: u.username, password: '', role: u.role as StaffRole, tabs: u.tabs as AccessTab[], active: u.active }); }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"><Pencil className="h-3.5 w-3.5" /> Edit</button>
                          <button type="button" title={u.active ? 'Turn off – they cannot sign in' : 'Turn on again'} onClick={() => toggleActive(u)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"><Power className="h-3.5 w-3.5" /> {u.active ? 'Turn off' : 'Turn on'}</button>
                          <button type="button" title="Delete this login" onClick={() => setDeleting(u)}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/40"><Trash2 className="h-3.5 w-3.5" /> Delete</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {form && (
        <LoginForm initial={form} onClose={() => setForm(null)} onSaved={(u, pw) => {
          setForm(null); load();
          if (pw) setHandOver({ name: u.name, username: u.username, password: pw });
          else notify(`${u.name}'s login is saved.`);
        }} />
      )}
      {handOver && <HandOver {...handOver} onClose={() => setHandOver(null)} />}
      {deleting && (
        <Modal title="Delete this login?" onClose={() => setDeleting(null)}>
          <p className="text-sm text-slate-700 dark:text-slate-300"><strong>{deleting.name}</strong> ({deleting.username}) will be signed out and can no longer sign in. Their past work stays in the records.</p>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className={btn} onClick={() => setDeleting(null)}>Cancel</button>
            <button type="button" className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-2 text-sm font-medium text-white hover:bg-amber-700"
              onClick={async () => {
                try { await api(`/api/users/${deleting.id}`, { method: 'DELETE' }); notify(`${deleting.name}'s login is deleted.`); setDeleting(null); load(); }
                catch (e: any) { setErr(e.message); setDeleting(null); }
              }}><Trash2 className="h-4 w-4" /> Delete login</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, children, onClose, wide }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`w-full ${wide ? 'max-w-2xl' : 'max-w-md'} rounded-lg border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900`}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

function LoginForm({ initial, onClose, onSaved }: { initial: Form; onClose: () => void; onSaved: (u: StaffUser, password: string | null) => void }) {
  const editing = !!initial.id;
  const [f, setF] = useState<Form>(initial);
  const [userTouched, setUserTouched] = useState(editing);
  const [showPw, setShowPw] = useState(!editing);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const toggleTab = (t: AccessTab) => set({ tabs: f.tabs.includes(t) ? f.tabs.filter((x) => x !== t) : ALL_TABS.filter((x) => x === t || f.tabs.includes(x)) });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (f.name.trim().length < 2) return setErr('Enter the employee’s name (at least 2 letters).');
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(f.username.trim())) return setErr('Username must be 3 to 32 letters or numbers (you can also use . _ -), with no spaces.');
    if (!editing || f.password) {
      if (f.password.length < 6) return setErr('Password must be at least 6 characters.');
      if (/^\s|\s$/.test(f.password)) return setErr('Password cannot start or end with a space.');
    }
    if (!f.tabs.length) return setErr('Tick at least one tab this employee can open.');
    setBusy(true);
    try {
      const body = { name: f.name.trim(), username: f.username.trim(), role: f.role, tabs: f.tabs, ...(editing ? { active: f.active } : {}), ...(f.password ? { password: f.password } : {}) };
      const u = await api<StaffUser>(editing ? `/api/users/${f.id}` : '/api/users', { method: editing ? 'PUT' : 'POST', body: JSON.stringify(body) });
      onSaved(u, f.password ? f.password : null);
    } catch (ex: any) { setErr(ex.message); } finally { setBusy(false); }
  };

  const lbl = 'mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300';
  return (
    <Modal title={editing ? `Edit login – ${initial.name}` : 'Add staff login'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={lbl}>Employee name *</span>
            <input className={ctl} value={f.name} maxLength={80} autoFocus
              onChange={(e) => set({ name: e.target.value, ...(userTouched ? {} : { username: usernameFrom(e.target.value) }) })} />
          </label>
          <label className="block">
            <span className={lbl}>Username *</span>
            <input className={`${ctl} font-mono`} value={f.username} maxLength={32} autoCapitalize="none" spellCheck={false} autoComplete="off"
              onChange={(e) => { setUserTouched(true); set({ username: e.target.value.replace(/\s/g, '') }); }} />
          </label>
          <label className="block">
            <span className={lbl}>Role *</span>
            <KeyboardSelect
              className={ctl}
              ariaLabel="Role"
              placeholder="Select role…"
              value={f.role}
              onChange={(v) => set({ role: v as StaffRole })}
              options={STAFF_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
            />
          </label>
          <label className="block">
            <span className={lbl}>{editing ? 'New password' : 'Password *'}</span>
            <span className="flex gap-2">
              <span className="relative block flex-1">
                <input className={`${ctl} pr-9 font-mono`} type={showPw ? 'text' : 'password'} value={f.password} maxLength={64} autoComplete="new-password"
                  onChange={(e) => set({ password: e.target.value })} placeholder={editing ? 'Leave empty to keep' : ''} />
                <button type="button" onClick={() => setShowPw(!showPw)} aria-label={showPw ? 'Hide password' : 'Show password'} title={showPw ? 'Hide password' : 'Show password'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                  {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </span>
              <button type="button" className={btn} onClick={() => { set({ password: makePassword() }); setShowPw(true); }} title="Make a strong password"><Wand2 className="h-4 w-4" /> Generate</button>
            </span>
          </label>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-sm font-medium text-slate-700 dark:text-slate-300">Tabs this employee can open *</span>
            <span className="flex gap-3 text-xs">
              <button type="button" className="font-medium text-indigo-700 hover:underline dark:text-indigo-300" onClick={() => set({ tabs: [...ALL_TABS] })}>Select all</button>
              <button type="button" className="font-medium text-slate-600 hover:underline dark:text-slate-400" onClick={() => set({ tabs: [] })}>Clear</button>
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {ACCESS_TABS.map((t) => {
              const on = f.tabs.includes(t.id);
              return (
                <label key={t.id} className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 ${on ? 'border-indigo-300 bg-indigo-50/60 dark:border-indigo-800 dark:bg-indigo-950/30' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/50'}`}>
                  <input type="checkbox" checked={on} onChange={() => toggleTab(t.id)} className="mt-0.5 h-4 w-4 accent-indigo-600" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">{t.label}</span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">{t.sub}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        {editing && (
          <label className="flex items-center gap-2.5 text-sm">
            <input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} className="h-4 w-4 accent-indigo-600" />
            <span><span className="font-medium text-slate-900 dark:text-slate-100">Login is on</span> <span className="text-slate-500 dark:text-slate-400">– untick to stop this employee signing in</span></span>
          </label>
        )}

        {err && <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{err}</p>}
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button className={primary} disabled={busy}><Check className="h-4 w-4" /> {busy ? 'Saving…' : editing ? 'Save changes' : 'Create login'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** After saving a password: show it once so the Owner / Admin can hand it to the employee. */
function HandOver({ name, username, password, onClose }: { name: string; username: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `ERP sign-in for ${name}\nUsername: ${username}\nPassword: ${password}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ }
  };
  return (
    <Modal title="Login ready" onClose={onClose}>
      <p className="text-sm text-slate-700 dark:text-slate-300">Give these to <strong>{name}</strong>. The password is not shown again – you can always set a new one with Edit.</p>
      <dl className="mt-4 space-y-2 rounded-md border border-slate-200 bg-slate-50 p-4 font-mono text-sm dark:border-slate-700 dark:bg-slate-800/60">
        <div className="flex justify-between gap-3"><dt className="text-slate-500 dark:text-slate-400">Username</dt><dd className="font-semibold text-slate-900 dark:text-slate-100">{username}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-slate-500 dark:text-slate-400">Password</dt><dd className="font-semibold text-slate-900 dark:text-slate-100">{password}</dd></div>
      </dl>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className={btn} onClick={copy}>{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className={primary} onClick={onClose}><KeyRound className="h-4 w-4" /> Done</button>
      </div>
    </Modal>
  );
}
