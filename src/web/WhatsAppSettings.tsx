import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, LogOut, MessageCircle, QrCode, RefreshCw, Smartphone } from 'lucide-react';
import { api } from './api';

type WaStatus = {
  state: 'disconnected' | 'starting' | 'qr' | 'connected';
  qr: string | null;
  number: string | null;
  name: string | null;
  connected_at: string | null;
  error: string | null;
  who: string;
};

const btnMain = 'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50';
const btnLine = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800';

const STATE_CHIP: Record<WaStatus['state'], { label: string; cls: string }> = {
  connected: { label: 'Connected', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900' },
  qr: { label: 'Waiting for scan', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-900' },
  starting: { label: 'Connecting…', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-900' },
  disconnected: { label: 'Not connected', cls: 'bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700' },
};

/** Plain words for the errors people actually see here */
const friendly = (msg: string) => (/\(404\)/.test(msg)
  ? 'The server is still running an older version without WhatsApp settings. Restart the server (stop it, then run "npm start" again) and reload this page.'
  : /failed to fetch|networkerror/i.test(msg)
    ? 'Cannot reach the server. Make sure it is running, then reload this page.'
    : msg);

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/** Settings › WhatsApp settings: link your own WhatsApp by scanning a QR code. Each login links its own number. */
export function WhatsAppSettings({ notify }: { notify: (m: string) => void }) {
  const [st, setSt] = useState<WaStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const was = useRef<WaStatus['state'] | null>(null);

  const load = useCallback(() => api<WaStatus>('/api/whatsapp/status').then((s) => { setSt(s); setErr(null); }).catch((e) => setErr(friendly(e.message))), []);
  useEffect(() => { load(); }, [load]);

  // Check often while a QR is showing or connecting, slowly otherwise
  const state = st?.state;
  useEffect(() => {
    const ms = state === 'qr' || state === 'starting' ? 2000 : 10000;
    const t = setInterval(load, ms);
    return () => clearInterval(t);
  }, [state, load]);

  // Tell the user once the scan worked
  useEffect(() => {
    if (state === 'connected' && (was.current === 'qr' || was.current === 'starting')) notify(`WhatsApp connected${st?.number ? ` – ${st.number}` : ''}.`);
    was.current = state ?? null;
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (path: 'connect' | 'logout') => {
    setBusy(true); setErr(null);
    try {
      const s = await api<WaStatus>(`/api/whatsapp/${path}`, { method: 'POST', body: '{}' });
      setSt(s);
      if (path === 'logout') notify('WhatsApp disconnected from this login.');
    } catch (e: any) { setErr(friendly(e.message)); } finally { setBusy(false); setConfirmOff(false); }
  };

  const chip = STATE_CHIP[st?.state ?? 'disconnected'];

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4 dark:border-slate-800 dark:bg-slate-800/50">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-md bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"><MessageCircle className="h-5 w-5" /></span>
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">WhatsApp settings</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">{st ? <>Linking WhatsApp for <strong className="font-medium text-slate-700 dark:text-slate-300">{st.who}</strong> – every login links its own number</> : 'Loading…'}</p>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${chip.cls}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${st?.state === 'connected' ? 'bg-emerald-500' : st?.state === 'disconnected' || !st ? 'bg-slate-400' : 'animate-pulse bg-indigo-500'}`} />
          {chip.label}
        </span>
      </header>

      <div className="p-5">
        {err && <p role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{err}</p>}
        {st?.error && <p className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{st.error}</p>}

        {st?.state === 'connected' ? (
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400"><CheckCircle2 className="h-7 w-7" /></span>
              <div>
                <div className="text-lg font-semibold text-slate-900 dark:text-slate-100">{st.number ?? 'WhatsApp linked'}</div>
                <div className="text-sm text-slate-500 dark:text-slate-400">{st.name ? `${st.name} · ` : ''}Connected{st.connected_at ? ` since ${when(st.connected_at)}` : ''}</div>
              </div>
            </div>
            {confirmOff ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-slate-600 dark:text-slate-400">Unlink this WhatsApp?</span>
                <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50" disabled={busy} onClick={() => act('logout')}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />} Yes, disconnect
                </button>
                <button type="button" className={btnLine} disabled={busy} onClick={() => setConfirmOff(false)}>Cancel</button>
              </div>
            ) : (
              <button type="button" className={btnLine} onClick={() => setConfirmOff(true)}><LogOut className="h-4 w-4" /> Disconnect</button>
            )}
          </div>
        ) : (
          <div className="grid items-center gap-6 md:grid-cols-[1fr_auto]">
            <div>
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100"><Smartphone className="h-4 w-4 text-slate-400" /> How to link your WhatsApp</h3>
              <ul className="space-y-2.5 text-sm text-slate-600 dark:text-slate-400">
                {[
                  <>Press <strong className="text-slate-800 dark:text-slate-200">Generate QR</strong> – a QR code appears here.</>,
                  <>Open <strong className="text-slate-800 dark:text-slate-200">WhatsApp</strong> on your phone.</>,
                  <>Tap <strong className="text-slate-800 dark:text-slate-200">⋮ Menu</strong> (Android) or <strong className="text-slate-800 dark:text-slate-200">Settings</strong> (iPhone), then <strong className="text-slate-800 dark:text-slate-200">Linked devices</strong>.</>,
                  <>Tap <strong className="text-slate-800 dark:text-slate-200">Link a device</strong> and point the phone at the QR code.</>,
                ].map((t, i) => (
                  <li key={i} className="flex gap-2.5"><span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" /><span>{t}</span></li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col items-center gap-3">
              <div className="flex h-[260px] w-[260px] items-center justify-center rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-700">
                {st?.state === 'qr' && st.qr ? (
                  <img src={st.qr} alt="WhatsApp QR code – scan it with WhatsApp › Linked devices" className="h-full w-full" />
                ) : st?.state === 'starting' || busy ? (
                  <div className="flex flex-col items-center gap-2 text-sm text-slate-500"><Loader2 className="h-8 w-8 animate-spin text-indigo-500" /> Getting the QR code…</div>
                ) : (
                  <div className="flex flex-col items-center gap-2 text-center text-sm text-slate-400"><QrCode className="h-16 w-16" /> No QR code yet</div>
                )}
              </div>
              {st?.state === 'starting' ? null : st?.state === 'qr' ? (
                <button type="button" className={btnLine} disabled={busy} onClick={() => act('logout')}>Cancel</button>
              ) : (
                <button type="button" className={btnMain} disabled={busy || !st} onClick={() => act('connect')}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : st?.error ? <RefreshCw className="h-4 w-4" /> : <QrCode className="h-4 w-4" />}
                  {st?.error ? 'Generate new QR' : 'Generate QR'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
