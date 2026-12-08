import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';

/** yyyy-mm-dd → dd/mm/yyyy */
export const toDMY = (iso?: string | null) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('/') : '');

/** dd/mm/yyyy → yyyy-mm-dd, or null when it is not a real date */
export const fromDMY = (s: string): string | null => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const d = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd)));
  if (d.getUTCFullYear() !== Number(yyyy) || d.getUTCMonth() !== Number(mm) - 1 || d.getUTCDate() !== Number(dd)) return null;
  return `${yyyy}-${mm}-${dd}`;
};

/** Keep digits only and put the slashes in while typing: 25122027 → 25/12/2027 */
const mask = (s: string) => {
  const d = s.replace(/\D/g, '').slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4, 8)].filter(Boolean).join('/');
};

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max' | 'type'> & {
  /** yyyy-mm-dd (or '') */
  value: string;
  /** Gets yyyy-mm-dd, or '' when the box is cleared */
  onChange: (iso: string) => void;
  min?: string;
  max?: string;
};

/**
 * Date box that always shows and takes dd/mm/yyyy (the browser's own date box follows the PC's
 * language and can show mm/dd/yyyy). Type the digits, or pick from the calendar button.
 */
export function DateField({ value, onChange, min, max, className = '', disabled, required, ...rest }: Props) {
  const [text, setText] = useState(toDMY(value));
  const ref = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Value changed from outside (loaded, reset, picked) → show it
  useEffect(() => { if (fromDMY(text) !== value) setText(toDMY(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  // Browser checks on Save: half-typed, not a real date, or outside min / max
  const iso = fromDMY(text);
  const problem = text === ''
    ? (required ? 'Enter the date as dd/mm/yyyy.' : '')
    : !iso ? 'Enter a real date as dd/mm/yyyy.'
      : min && iso < min ? `Date must be on or after ${toDMY(min)}.`
        : max && iso > max ? `Date must be on or before ${toDMY(max)}.` : '';
  useEffect(() => { ref.current?.setCustomValidity(problem); }, [problem]);

  const type = (raw: string) => {
    const t = mask(raw);
    setText(t);
    if (t === '') onChange('');
    else { const v = fromDMY(t); if (v) onChange(v); }
  };
  const openPicker = () => {
    const p = picker.current as (HTMLInputElement & { showPicker?: () => void }) | null;
    if (!p) return;
    try { p.showPicker ? p.showPicker() : p.click(); } catch { p.click(); }
  };

  return (
    <span className="relative block">
      <input {...rest} ref={ref} type="text" inputMode="numeric" autoComplete="off" placeholder="dd/mm/yyyy" maxLength={10}
        className={`${className} pr-7`} value={text} disabled={disabled} required={required}
        onChange={(e) => type(e.target.value)}
        onBlur={(e) => { if (text && !iso) e.currentTarget.reportValidity(); rest.onBlur?.(e); }} />
      <button type="button" tabIndex={-1} onClick={openPicker} disabled={disabled} aria-label="Pick a date"
        className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-indigo-500 disabled:opacity-40">
        <CalendarDays className="h-4 w-4" />
      </button>
      {/* hidden native calendar, only used for picking */}
      <input ref={picker} type="date" tabIndex={-1} aria-hidden className="pointer-events-none absolute bottom-0 right-0 h-0 w-0 opacity-0"
        value={value || ''} min={min} max={max} onChange={(e) => { onChange(e.target.value); setText(toDMY(e.target.value)); }} />
    </span>
  );
}
