import React, { useState } from 'react';
import { Mail, MessageCircle, Share2 } from 'lucide-react';

/**
 * Share a document by WhatsApp or e-mail – just the channel, the number / address and one button.
 * WhatsApp opens WhatsApp (app or web) on that number with the bill written in the message;
 * E-mail opens the mail app with the subject and the bill as the body.
 */
type Channel = 'WHATSAPP' | 'EMAIL';
const PHONE_KEY = 'erp.share.phone';
const MAIL_KEY = 'erp.share.email';

/** 10-digit Indian mobile → 91XXXXXXXXXX; a number with country code is kept; empty → let WhatsApp ask */
export function waNumber(raw: string): string | null {
  const d = raw.replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10 && /^[6-9]/.test(d)) return `91${d}`;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  if (d.length >= 11 && d.length <= 15) return d;
  return null;
}
const emailOk = (s: string) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(s.trim());

export function ShareButton({ sharing, onClick }: { sharing?: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
      <Share2 className="h-4 w-4" /> {sharing ? 'Back to bill' : 'Share'}
    </button>
  );
}

export function SharePanel({ subject, whatsappText, emailText, onClose }: {
  subject: string; whatsappText: string; emailText: string; onClose: () => void;
}) {
  const [ch, setCh] = useState<Channel>('WHATSAPP');
  const [phone, setPhone] = useState(localStorage.getItem(PHONE_KEY) ?? '');
  const [mail, setMail] = useState(localStorage.getItem(MAIL_KEY) ?? '');
  const [err, setErr] = useState<string | null>(null);

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (ch === 'WHATSAPP') {
      const num = waNumber(phone);
      if (num === null) return setErr('Enter a valid mobile number (10 digits).');
      if (phone.trim()) localStorage.setItem(PHONE_KEY, phone.trim());
      window.open(`https://wa.me/${num}?text=${encodeURIComponent(whatsappText)}`, '_blank', 'noopener');
    } else {
      const to = mail.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
      if (!to.length || !to.every(emailOk)) return setErr('Enter a valid e-mail address.');
      localStorage.setItem(MAIL_KEY, mail.trim());
      window.location.href = `mailto:${to.join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(emailText)}`;
    }
  };

  // the app's dark theme colours every input – keep these light inside the white window
  const box = '!bg-white !text-slate-900 w-full border border-slate-300 px-3 py-2.5 text-sm outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100';
  const tab = (c: Channel, label: string, Icon: typeof Mail) => (
    <button type="button" onClick={() => { setCh(c); setErr(null); }} aria-pressed={ch === c}
      className={`flex flex-1 flex-col items-center gap-1.5 rounded-xl border-2 px-4 py-4 text-sm font-semibold transition ${ch === c ? 'border-indigo-600 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50'}`}>
      <Icon className="h-6 w-6" /> {label}
    </button>
  );

  return (
    <form onSubmit={send} className="no-print mx-auto max-w-md space-y-4 px-6 py-8">
      <div className="text-center">
        <div className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-full bg-indigo-100 text-indigo-600"><Share2 className="h-5 w-5" /></div>
        <h3 className="text-base font-semibold text-slate-900">Share bill</h3>
        <p className="text-sm text-slate-500">{subject}</p>
      </div>
      <div className="flex gap-3">
        {tab('WHATSAPP', 'WhatsApp', MessageCircle)}
        {tab('EMAIL', 'E-mail', Mail)}
      </div>
      {ch === 'WHATSAPP' ? (
        <div className="flex">
          <span className="inline-flex items-center rounded-l-lg border border-r-0 border-slate-300 bg-slate-50 px-3 text-sm text-slate-500">+91</span>
          <input key="wa" autoFocus value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+\s-]/g, ''))} inputMode="tel" placeholder="Mobile number" maxLength={18} aria-label="Mobile number"
            className={`${box} rounded-r-lg`} />
        </div>
      ) : (
        <input key="mail" autoFocus value={mail} onChange={(e) => setMail(e.target.value)} type="text" inputMode="email" placeholder="E-mail address" aria-label="E-mail address"
          className={`${box} rounded-lg`} />
      )}
      {err && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{err}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
        <button className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
          {ch === 'WHATSAPP' ? <><MessageCircle className="h-4 w-4" /> Send on WhatsApp</> : <><Mail className="h-4 w-4" /> Send by E-mail</>}
        </button>
      </div>
    </form>
  );
}
