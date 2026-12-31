import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarClock, LogIn, LogOut, X } from 'lucide-react';
import { ROLE_LABEL, api, getRole, getRoleName, type Role } from './api';
import { expiryText } from '../shared/expiryMonth';

/**
 * Expiring-products popup for EMPLOYEES only (Purchase Manager, Manager – never Owner or Admin).
 * Shows every product batch still in stock that expires within the next 2 months (expiry is a month,
 * so "within 2 months" = up to the end of the month two months from now), plus anything already expired.
 * It pops up: once a day when the app is opened, on every login (switching into an employee role)
 * and on every logout (switching out of it / Log out).
 */
export const EMPLOYEE_ROLES: Role[] = ['PURCHASE_MANAGER', 'MANAGER'];
export const isEmployee = (r: Role) => EMPLOYEE_ROLES.includes(r);
export const EXPIRY_ALERT_MONTHS = 2;

type Reason = 'login' | 'logout' | 'daily';
type Item = { product_id: number; name: string; sku: string; unit: string; batch_no: string; expiry_date: string; days_left: number; qty_left: number };

const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
/** Last day of the month that is `months` after today's month */
function limitDate(months: number) {
  const d = new Date();
  const end = new Date(Date.UTC(d.getFullYear(), d.getMonth() + months + 1, 0));
  return end.toISOString().slice(0, 10);
}
const qtyFmt = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export async function loadExpiring(): Promise<Item[]> {
  const data = await api('/api/stock/expiry');
  const limit = limitDate(EXPIRY_ALERT_MONTHS);
  const out: Item[] = [];
  for (const p of data?.products ?? []) {
    for (const b of p.batches ?? []) {
      if (b.expiry_date <= limit) out.push({ product_id: p.product_id, name: p.name, sku: p.sku, unit: p.unit, batch_no: b.batch_no, expiry_date: b.expiry_date, days_left: b.days_left, qty_left: b.qty_left });
    }
  }
  return out.sort((a, b) => a.expiry_date.localeCompare(b.expiry_date) || a.name.localeCompare(b.name));
}

// --- trigger: any part of the app can ask for the popup and wait until it is closed ------------------
type Request = { reason: Reason; role: Role; name: string; done: () => void };
let host: ((r: Request) => void) | null = null;

/** Shows the popup for this employee (does nothing for Owner / Admin or when nothing is expiring). Resolves when closed. */
export function showExpiryAlert(reason: Reason, role: Role = getRole(), name: string = getRoleName(role)): Promise<void> {
  if (!isEmployee(role) || !host) return Promise.resolve();
  if (reason !== 'logout') markShown(role, name);
  return new Promise((done) => host!({ reason, role, name, done }));
}

const shownKey = (role: Role, name: string) => `erp.expiryAlert.${role}.${name.trim().toLowerCase()}`;
const markShown = (role: Role, name: string) => localStorage.setItem(shownKey(role, name), localToday());
/** Daily popup when the app is opened: once a day per employee */
export function dailyExpiryAlert() {
  const role = getRole(); const name = getRoleName(role);
  if (!isEmployee(role) || name.length < 2) return;
  if (localStorage.getItem(shownKey(role, name)) === localToday()) return;
  showExpiryAlert('daily', role, name);
}

export function ExpiryAlertHost({ onOpenExpiry }: { onOpenExpiry?: () => void }) {
  const [req, setReq] = useState<Request | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);

  useEffect(() => {
    host = (r) => {
      loadExpiring().then((list) => {
        if (!list.length) { r.done(); return; } // nothing expiring → no popup
        setItems(list); setReq(r);
      }).catch(() => r.done());
    };
    // first open of the day
    const t = setTimeout(dailyExpiryAlert, 300);
    return () => { host = null; clearTimeout(t); };
  }, []);

  const close = () => { const r = req; setReq(null); setItems(null); r?.done(); };
  useEffect(() => {
    if (!req) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (!req || !items) return null;
  const expired = items.filter((i) => i.days_left <= 0).length;
  const products = new Set(items.map((i) => i.product_id)).size;
  const title = req.reason === 'logout' ? 'Before you log out' : req.reason === 'login' ? 'Welcome' : 'Good day';
  const Icon = req.reason === 'logout' ? LogOut : req.reason === 'login' ? LogIn : CalendarClock;

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-slate-900/60 p-4" role="dialog" aria-modal="true" aria-labelledby="exp-alert-title">
      <div className="my-10 w-full max-w-2xl overflow-hidden rounded-xl border border-amber-300 bg-white shadow-2xl dark:border-amber-700 dark:bg-slate-900">
        <div className="flex items-start gap-3 border-b border-amber-200 bg-amber-50 px-5 py-4 dark:border-amber-900 dark:bg-amber-950/40">
          <div className="rounded-full bg-amber-500 p-2 text-white"><CalendarClock className="h-5 w-5" /></div>
          <div className="flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300"><Icon className="h-3.5 w-3.5" /> {title}, {req.name || ROLE_LABEL[req.role]} ({ROLE_LABEL[req.role]})</div>
            <h2 id="exp-alert-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">Products expiring in the next {EXPIRY_ALERT_MONTHS} months</h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {products} product{products === 1 ? '' : 's'} · {items.length} batch{items.length === 1 ? '' : 'es'} in stock expire by {expiryText(limitDate(EXPIRY_ALERT_MONTHS))}
              {expired ? <> · <strong className="text-amber-800 dark:text-amber-300">{expired} already expired</strong></> : null}. Use or sell these first.
            </p>
          </div>
          <button onClick={close} className="rounded p-1 text-slate-500 hover:bg-amber-100 dark:hover:bg-amber-900/50" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[55vh] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-100 text-left text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              <tr><th className="px-4 py-2">Product</th><th className="px-3 py-2">Batch</th><th className="px-3 py-2">Expiry</th><th className="px-3 py-2 text-right">Qty in stock</th><th className="px-4 py-2 text-right">Status</th></tr>
            </thead>
            <tbody>
              {items.map((i, k) => (
                <tr key={k} className={`border-b border-slate-100 dark:border-slate-800 ${i.days_left <= 0 ? 'bg-purple-50 dark:bg-purple-900/25' : i.days_left <= 30 ? 'bg-amber-50 dark:bg-amber-900/20' : ''}`}>
                  <td className="px-4 py-2"><div className="font-medium text-slate-900 dark:text-slate-100">{i.name}</div><div className="text-xs text-slate-500">{i.sku}</div></td>
                  <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{i.batch_no || '—'}</td>
                  <td className="px-3 py-2 font-semibold tabular-nums">{expiryText(i.expiry_date)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{qtyFmt(i.qty_left)} {i.unit}</td>
                  <td className="px-4 py-2 text-right">
                    {i.days_left <= 0
                      ? <span className="rounded-full bg-purple-700 px-2 py-0.5 text-xs font-semibold text-white dark:bg-purple-500">Expired</span>
                      : <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${i.days_left <= 30 ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'}`}>{i.days_left} day{i.days_left === 1 ? '' : 's'} left</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">
          {onOpenExpiry && req.reason !== 'logout' && (
            <button onClick={() => { close(); onOpenExpiry(); }} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Open Shortest Expiry</button>
          )}
          <button autoFocus onClick={close} className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700">
            {req.reason === 'logout' ? 'OK, log out' : 'OK, got it'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
