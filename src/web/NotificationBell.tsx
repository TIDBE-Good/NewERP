import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, CheckCheck, Trash2, X } from 'lucide-react';
import { ROLE_LABEL, api, getRole, isAdmin } from './api';

/**
 * Owner / Admin portal: notifications of every action done by the employees (Purchase Manager, Manager).
 * Bell in the top bar with the unread count and the list; deletes / cancellations also pop up
 * until they are acknowledged. Refreshes every 20 seconds.
 */
type Item = {
  id: number; at: string; section: string; action: string; label: string; reference: string; summary: string;
  done_by: string; done_role: string; done_role_label: string; alert: boolean; unread: boolean;
};
type Data = { items: Item[]; unread: number; alerts: Item[]; alerts_pending: number; last_id: number };

const POLL_MS = 20000;
const when = (at: string) => {
  const [d, t] = at.split(' ');
  const today = new Date(); const local = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return `${d === local ? 'Today' : d.split('-').reverse().join('/')} ${t?.slice(0, 5) ?? ''}`;
};

export function NotificationBell() {
  const [data, setData] = useState<Data | null>(null);
  const [open, setOpen] = useState(false);
  const [onlyAlerts, setOnlyAlerts] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const allowed = isAdmin(); // Admin or Owner signed in with the PIN

  const load = useCallback(() => { if (isAdmin()) api<Data>('/api/notifications').then(setData).catch(() => {}); }, []);
  useEffect(() => {
    if (!allowed) return;
    load();
    const t = setInterval(load, POLL_MS);
    const vis = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [allowed, load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  if (!allowed) return null;
  const markAll = () => api<Data>('/api/notifications/read', { method: 'POST', body: JSON.stringify({ up_to: data?.last_id }) }).then(setData).catch(() => {});
  const ack = () => api<Data>('/api/notifications/ack', { method: 'POST', body: JSON.stringify({ up_to: data?.alerts[0]?.id }) }).then(setData).catch(() => {});
  const list = (data?.items ?? []).filter((i) => !onlyAlerts || i.alert);
  const unread = data?.unread ?? 0;

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => { setOpen(!open); if (!open) load(); }} title="Employee activity" aria-label={`Notifications${unread ? ` – ${unread} new` : ''}`}
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800">
        <Bell className="h-4 w-4" />
        {unread > 0 && (
          <span className={`absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full px-1 text-center text-[10px] font-bold leading-[18px] text-white ${data?.alerts_pending ? 'bg-amber-500' : 'bg-indigo-600'}`}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div data-esc-layer className="absolute right-0 z-40 mt-1 w-[min(92vw,440px)] overflow-hidden rounded-lg border border-slate-200 bg-white text-sm text-slate-800 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
            <div>
              <div className="font-semibold">Employee activity</div>
              <div className="text-xs text-slate-500 dark:text-slate-400">What the Purchase Manager and Manager did · {ROLE_LABEL[getRole()]} view</div>
            </div>
            <button type="button" onClick={markAll} disabled={!unread} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-40 dark:text-indigo-300 dark:hover:bg-indigo-950/50">
              <CheckCheck className="h-3.5 w-3.5" /> Mark all read
            </button>
          </div>
          <div className="flex gap-1 border-b border-slate-200 px-3 py-2 text-xs dark:border-slate-700">
            {[false, true].map((a) => (
              <button key={String(a)} type="button" onClick={() => setOnlyAlerts(a)}
                className={`rounded-full px-2.5 py-1 font-medium ${onlyAlerts === a ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                {a ? 'Deleted / cancelled' : `All${unread ? ` · ${unread} new` : ''}`}
              </button>
            ))}
          </div>
          <ul className="max-h-[60vh] overflow-y-auto">
            {list.length === 0 && <li className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">{onlyAlerts ? 'No bills deleted or cancelled by employees.' : 'No employee activity yet.'}</li>}
            {list.map((i) => (
              <li key={i.id} className={`border-b border-slate-100 px-4 py-2.5 last:border-0 dark:border-slate-800 ${i.alert ? 'bg-amber-50 dark:bg-amber-950/25' : i.unread ? 'bg-indigo-50/60 dark:bg-indigo-950/20' : ''}`}>
                <div className="flex items-start gap-2">
                  {i.unread && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-indigo-600" aria-label="new" />}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {i.alert && <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white"><Trash2 className="h-3 w-3" /> {i.action.startsWith('CANCEL') ? 'Cancelled' : 'Deleted'}</span>}
                      <span className="font-medium">{i.label}</span>
                      {i.reference && <span className="text-slate-500 dark:text-slate-400">· {i.reference}</span>}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{i.summary}</div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{i.done_by} ({i.done_role_label}) · {when(i.at)} · {i.section}</div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {data && data.alerts.length > 0 && <DeleteAlert items={data.alerts} onAck={ack} />}
    </div>
  );
}

/** Pops up for the Owner / Admin when an employee has deleted or cancelled a bill, until acknowledged */
function DeleteAlert({ items, onAck }: { items: Item[]; onAck: () => void }) {
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-slate-900/60 p-4" role="alertdialog" aria-modal="true" aria-labelledby="del-alert-title">
      <div className="my-12 w-full max-w-lg overflow-hidden rounded-xl border border-amber-300 bg-white shadow-2xl dark:border-amber-700 dark:bg-slate-900">
        <div className="flex items-start gap-3 border-b border-amber-200 bg-amber-50 px-5 py-4 dark:border-amber-900 dark:bg-amber-950/40">
          <div className="rounded-full bg-amber-500 p-2 text-white"><Trash2 className="h-5 w-5" /></div>
          <div className="flex-1">
            <h2 id="del-alert-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {items.length === 1 ? 'A bill was deleted by an employee' : `${items.length} bills were deleted or cancelled by employees`}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">Shown to both the Owner and the Admin.</p>
          </div>
          <button onClick={onAck} className="rounded p-1 text-slate-500 hover:bg-amber-100 dark:hover:bg-amber-900/50" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto">
          {items.map((i) => (
            <li key={i.id} className="border-b border-slate-100 px-5 py-3 last:border-0 dark:border-slate-800">
              <div className="font-medium text-slate-900 dark:text-slate-100">{i.label}</div>
              <div className="text-sm text-slate-700 dark:text-slate-300">{i.summary}</div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">By <strong>{i.done_by}</strong> ({i.done_role_label}) · {when(i.at)}</div>
            </li>
          ))}
        </ul>
        <div className="flex justify-end border-t border-slate-200 px-5 py-3 dark:border-slate-800">
          <button autoFocus onClick={onAck} className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700">OK, noted</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
