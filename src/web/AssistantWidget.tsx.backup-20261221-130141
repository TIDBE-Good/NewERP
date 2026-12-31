import React, { useEffect, useRef, useState } from 'react';
import { Bot, ChevronRight, MessageSquare, RotateCcw, SendHorizontal, Sparkles, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { api } from './api';

/**
 * ERP Assistant – the chat bubble in the bottom-right corner.
 * It answers from the live ERP data, limited on the server to what the signed-in person may see:
 * Owner / Admin get everything, an employee only the tabs on their login.
 */
type Info = { who: string; role: string; full: boolean; areas: string[]; suggestions: string[]; engine: 'built-in' | 'local-ai' | 'claude' };
/** id = this answer in the server's chat log (built-in engine) – used for 👍 / 👎, which the assistant learns from */
type Msg = { role: 'user' | 'assistant'; text: string; id?: number; fb?: 1 | -1 };
type Reply = { reply: string; engine: 'built-in' | 'local-ai' | 'claude'; suggestions: string[]; id?: number; learned?: boolean };

const ROLE_WORD: Record<string, string> = { OWNER: 'Owner', ADMIN: 'Admin', MANAGER: 'Manager', PURCHASE_MANAGER: 'Purchase Manager' };
const storeKey = (i: Info) => `erp.assistant.${i.role}.${i.who}`;
const askedKey = (i: Info) => `erp.assistant.asked.${i.role}.${i.who}`;

/** Good morning / afternoon / evening – from the clock right now */
export function greetingFor(d: Date): string {
  const h = d.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** The three questions this person asks most (ties keep the usual order) */
export function topQuestions(all: string[], counts: Record<string, number>, n = 3): string[] {
  return all.map((q, i) => ({ q, i, c: counts[q] ?? 0 })).sort((a, b) => b.c - a.c || a.i - b.i).slice(0, n).map((x) => x.q);
}

/** **bold** and "• " bullet lines – everything else is plain text (React escapes it) */
function Rich({ text }: { text: string }) {
  const inline = (s: string, k: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4
      ? <strong key={`${k}-${i}`} className="font-semibold text-slate-900 dark:text-white">{p.slice(2, -2)}</strong>
      : <React.Fragment key={`${k}-${i}`}>{p}</React.Fragment>));
  const blocks = text.split(/\n{2,}/);
  return (
    <div className="space-y-2">
      {blocks.map((b, bi) => {
        const lines = b.split('\n').filter((l) => l.trim() !== '');
        return (
          <div key={bi} className="space-y-0.5">
            {lines.map((l, li) => {
              const m = l.match(/^\s*[•\-*]\s+(.*)$/);
              return m
                ? <div key={li} className="flex gap-1.5 pl-1"><span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-indigo-500 dark:bg-indigo-400" /><span>{inline(m[1], `${bi}-${li}`)}</span></div>
                : <div key={li}>{inline(l, `${bi}-${li}`)}</div>;
            })}
          </div>
        );
      })}
    </div>
  );
}

export function AssistantWidget({ signedIn }: { signedIn: boolean }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [infoErr, setInfoErr] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => new Date());
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  // Who is asking + what they may see (loaded when the chat is first opened)
  useEffect(() => {
    if (!open || info) return;
    let live = true;
    api<Info>('/api/assistant/info')
      .then((i) => {
        if (!live) return;
        setInfo(i); setInfoErr(null);
        try { setCounts(JSON.parse(localStorage.getItem(askedKey(i)) || '{}') || {}); } catch { setCounts({}); }
        try { const saved = JSON.parse(sessionStorage.getItem(storeKey(i)) || '[]'); if (Array.isArray(saved)) setMsgs(saved.slice(-30)); } catch { /* ignore */ }
      })
      .catch((e) => live && setInfoErr(e.message));
    return () => { live = false; };
  }, [open, info]);

  // Keep this chat for this browser tab (per person)
  useEffect(() => { if (info) sessionStorage.setItem(storeKey(info), JSON.stringify(msgs.slice(-30))); }, [msgs, info]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }); }, [msgs, busy, open]);
  useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 30); }, [open]);
  // Keep the greeting right as the day goes on
  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(t);
  }, [open]);

  // Esc closes the chat (the global Esc = Back stays quiet while it is open – see data-esc-layer)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (document.querySelector('[aria-modal="true"]')) return; // a pop-up window is on top – it closes first
      e.preventDefault();
      setOpen(false);
      btnRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!signedIn) return null;

  const send = async (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    const history = msgs.slice(-10);
    if (info && info.suggestions.includes(question)) {
      const next = { ...counts, [question]: (counts[question] ?? 0) + 1 };
      setCounts(next);
      localStorage.setItem(askedKey(info), JSON.stringify(next));
    }
    setMsgs((m) => [...m, { role: 'user', text: question }]);
    setText('');
    setBusy(true);
    try {
      const r = await api<Reply>('/api/assistant/chat', { method: 'POST', body: JSON.stringify({ message: question, history }) });
      setMsgs((m) => [...m, { role: 'assistant', text: r.reply, id: r.id }]);
    } catch (e: any) {
      setMsgs((m) => [...m, { role: 'assistant', text: `Sorry – ${e.message || 'the server could not answer'}.` }]);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  // 👍 / 👎 – the assistant learns from it (👎 un-learns that meaning for that wording)
  const rate = async (index: number, helpful: boolean) => {
    const m = msgs[index];
    if (!m?.id || m.fb) return;
    setMsgs((all) => all.map((x, i) => (i === index ? { ...x, fb: helpful ? 1 : -1 } : x)));
    try {
      await api('/api/assistant/feedback', { method: 'POST', body: JSON.stringify({ id: m.id, helpful }) });
    } catch {
      setMsgs((all) => all.map((x, i) => (i === index ? { ...x, fb: undefined } : x)));
    }
  };

  const clear = () => { setMsgs([]); if (info) sessionStorage.removeItem(storeKey(info)); inputRef.current?.focus(); };
  const first = info?.who.split(' ')[0] || '';

  return (
    <div className="print:hidden">
      {open && (
        <section
          data-esc-layer
          role="region"
          aria-label="ERP Assistant chat"
          className="fixed bottom-[5.5rem] right-4 z-40 flex h-[min(600px,calc(100vh-7.5rem))] w-[min(400px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/20 dark:border-slate-700 dark:bg-slate-900 dark:shadow-black/50 sm:right-6"
        >
          {/* Header */}
          <div className="flex items-center gap-3 bg-slate-900 px-4 py-3 text-white dark:border-b dark:border-slate-800">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 shadow-inner dark:bg-indigo-500"><Bot className="h-[18px] w-[18px]" /></span>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="flex items-center gap-2">
                <span className="truncate text-[15px] font-semibold tracking-tight">ERP Assistant</span>
                {info && (
                  <span title={info.engine === 'built-in' ? 'Free built-in assistant' : info.engine === 'local-ai' ? 'Free AI running on this computer' : 'Claude AI'} className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${info.engine === 'claude' ? 'bg-violet-500/20 text-violet-200' : 'bg-emerald-500/20 text-emerald-200'}`}>
                    {info.engine === 'claude' ? 'Claude AI' : info.engine === 'local-ai' ? 'Local AI · Free' : 'Free'}
                  </span>
                )}
              </div>
              <div className="truncate text-xs text-slate-400">
                {info ? `${info.who} · ${ROLE_WORD[info.role] ?? info.role}${info.full ? ' · full access' : ''}` : 'Answers from your live ERP data'}
              </div>
            </div>
            <button type="button" onClick={clear} title="Start a new chat" aria-label="Start a new chat" className="rounded-md p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"><RotateCcw className="h-4 w-4" /></button>
            <button type="button" onClick={() => { setOpen(false); btnRef.current?.focus(); }} title="Close (Esc)" aria-label="Close chat" className="rounded-md p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
          </div>

          {/* Messages */}
          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto bg-slate-50 px-4 py-4 text-sm dark:bg-slate-950/60" aria-live="polite">
            {infoErr && <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-800 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-200">{infoErr}</div>}
            {!infoErr && !msgs.length && (
              info ? (
                <div className="flex flex-col items-center px-1 pt-6 text-center">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 shadow-sm dark:bg-indigo-500/15 dark:text-indigo-300"><Sparkles className="h-6 w-6" /></span>
                  <h2 className="mt-4 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">{greetingFor(now)}, {first || 'there'}</h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">How can I help you today?</p>
                  <div className="mt-6 w-full text-left">
                    <div className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">Frequently asked</div>
                    <div className="space-y-2">
                      {topQuestions(info.suggestions, counts).map((q) => (
                        <button key={q} type="button" onClick={() => send(q)} disabled={busy}
                          className="group flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-left text-sm font-medium text-slate-700 shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-500/50 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-200">
                          <MessageSquare className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400" />
                          <span className="flex-1">{q}</span>
                          <ChevronRight className="h-4 w-4 shrink-0 text-slate-300 transition-colors group-hover:text-indigo-500 dark:text-slate-600" />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : <p className="pt-6 text-center text-slate-500 dark:text-slate-400">Loading…</p>
            )}
            {msgs.map((m, i) => (m.role === 'user' ? (
              <div key={i} className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-indigo-600 px-3.5 py-2 text-white shadow-sm dark:bg-indigo-500">{m.text}</div>
              </div>
            ) : (
              <div key={i} className="flex gap-2.5">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"><Bot className="h-4 w-4" /></span>
                <div className="min-w-0 max-w-[85%]">
                  <div className="break-words rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3.5 py-2.5 leading-relaxed text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    <Rich text={m.text} />
                  </div>
                  {m.id && (
                    <div className="mt-1 flex items-center gap-0.5 pl-1 text-[11px] text-slate-400 dark:text-slate-500">
                      {m.fb ? (
                        <span className="flex items-center gap-1 py-1">
                          {m.fb === 1 ? <ThumbsUp className="h-3.5 w-3.5 text-emerald-500" /> : <ThumbsDown className="h-3.5 w-3.5 text-amber-500" />}
                          {m.fb === 1 ? 'Thanks – I’ll remember that.' : 'Noted – ask in other words and I’ll learn what you meant.'}
                        </span>
                      ) : (
                        <>
                          <button type="button" onClick={() => rate(i, true)} title="Good answer – remember it" aria-label="Good answer"
                            className="rounded-md p-1 hover:bg-emerald-50 hover:text-emerald-600 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-400"><ThumbsUp className="h-3.5 w-3.5" /></button>
                          <button type="button" onClick={() => rate(i, false)} title="Not what I asked" aria-label="Not what I asked"
                            className="rounded-md p-1 hover:bg-amber-50 hover:text-amber-600 dark:hover:bg-amber-500/10 dark:hover:text-amber-400"><ThumbsDown className="h-3.5 w-3.5" /></button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )))}
            {busy && (
              <div className="flex gap-2.5" aria-label="Assistant is typing">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"><Bot className="h-4 w-4" /></span>
                <div className="flex items-center gap-1 rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3.5 py-3 dark:border-slate-700 dark:bg-slate-800">
                  {[0, 150, 300].map((d) => <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400" style={{ animationDelay: `${d}ms` }} />)}
                </div>
              </div>
            )}
          </div>

          {/* Input */}
          <form onSubmit={(e) => { e.preventDefault(); send(text); }} className="flex items-end gap-2 border-t border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            <textarea
              ref={inputRef}
              rows={1}
              value={text}
              maxLength={1000}
              disabled={!info}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }}
              placeholder={info ? 'Ask about sales, stock, vendors…' : 'Sign in to ask'}
              aria-label="Your question"
              className="max-h-28 min-h-[40px] flex-1 resize-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500"
            />
            <button type="submit" disabled={busy || !text.trim() || !info} title="Send (Enter)" aria-label="Send"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-indigo-500 dark:hover:bg-indigo-400">
              <SendHorizontal className="h-4 w-4" />
            </button>
          </form>
        </section>
      )}

      {/* Launcher – icon only, same indigo tile as the top-bar logo */}
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? 'Close ERP Assistant' : 'Open ERP Assistant'}
        className="fixed bottom-5 right-4 z-40 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-900/25 ring-1 ring-white/10 transition-colors hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 dark:bg-indigo-500 dark:shadow-black/40 dark:hover:bg-indigo-400 dark:focus-visible:ring-offset-slate-900 sm:right-6"
      >
        {open ? <X className="h-6 w-6" /> : <Bot className="h-6 w-6" />}
        {!open && (
          <span className="absolute -right-1 -top-1 flex h-3.5 w-3.5" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:hidden" />
            <span className="relative inline-flex h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-500 dark:border-slate-900" />
          </span>
        )}
      </button>
    </div>
  );
}
