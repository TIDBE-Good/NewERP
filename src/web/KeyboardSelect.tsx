import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search } from 'lucide-react';
import { focusNextAfter } from './arrowNav';

export type SelectOption = { value: string; label: string; group?: string; disabled?: boolean };

/**
 * Keyboard-friendly select dropdown (combobox):
 * - Arrow keys navigate to/from the button when closed (via arrowNav).
 * - Enter / Space / click opens the option list (and typing opens + filters when searchable).
 * - ArrowUp / ArrowDown browse options when open; Enter selects, closes, and advances focus.
 */
export function KeyboardSelect({
  options, value, onChange, placeholder, emptyText, ariaLabel, className, disabled, autoFocus, searchable, advanceTo, requiredChoice,
}: {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  emptyText?: string;
  ariaLabel: string;
  className: string;
  disabled?: boolean;
  autoFocus?: boolean;
  searchable?: boolean;
  /** Explicit next field when Enter selects an option. */
  advanceTo?: string;
  /** Keep arrow navigation on this empty select until the user chooses an option. */
  requiredChoice?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const canSearch = searchable ?? options.length > 8;
  const selected = options.find((o) => o.value === String(value));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
  }, [options, query]);

  const nextAvailable = (list: SelectOption[], start: number, step: number) => {
    for (let k = 0; k < list.length; k++) {
      const idx = (start + k * step + list.length) % list.length;
      if (!list[idx].disabled) return idx;
    }
    return -1;
  };

  const updatePos = () => {
    if (!btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const estH = Math.min(256, options.length * 36 + (canSearch ? 44 : 8));
    const spaceBelow = window.innerHeight - r.bottom;
    const top = spaceBelow < estH + 8 && r.top > estH + 8 ? Math.max(8, r.top - estH - 2) : r.bottom + 2;
    setPos({ left: r.left, top, width: Math.max(r.width, 180) });
  };

  const openList = (initialQuery = '') => {
    if (disabled || !options.length || !btnRef.current) return;
    updatePos();
    setQuery(initialQuery);
    const q = initialQuery.trim().toLowerCase();
    const list = q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : options;
    const idx = q ? nextAvailable(list, 0, 1) : list.findIndex((o) => o.value === String(value) && !o.disabled);
    setHi(idx >= 0 ? idx : nextAvailable(list, 0, 1));
    setOpen(true);
  };

  const pick = (opt: SelectOption, advance = false) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    setQuery('');
    const btn = btnRef.current;
    if (!btn) return;
    btn.focus({ preventScroll: true });
    if (advance) {
      // Let the selection's state update render before focusing a field that
      // may have just become enabled (for example, Invoice No. after Supplier).
      setTimeout(() => {
        const target = advanceTo ? btn.closest('form')?.querySelector<HTMLElement>(advanceTo) : null;
        if (target && !(target as HTMLInputElement).disabled) {
          target.focus({ preventScroll: true });
          if (target instanceof HTMLInputElement && target.type !== 'date') target.select();
        } else if (!advanceTo) focusNextAfter(btn);
      }, 30);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (canSearch) requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || listRef.current?.contains(t)) return;
      setOpen(false);
    };
    const sync = () => updatePos();
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [open, canSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll only the dropdown's own scroll container so the page never jumps
  useEffect(() => {
    if (!open || !scrollRef.current) return;
    const box = scrollRef.current;
    const el = box.querySelector<HTMLElement>(`[data-i="${hi}"]`);
    if (!el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [open, hi, filtered.length]);

  const handleOpenKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      btnRef.current?.focus({ preventScroll: true });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length) setHi((i) => nextAvailable(filtered, i + 1, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length) setHi((i) => nextAvailable(filtered, i - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (filtered[hi]) pick(filtered[hi], true);
    }
  };

  const onButtonKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (requiredChoice && !value && !open && e.key.startsWith('Arrow')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') openList();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) { openList(); return; }
      if (filtered[hi]) pick(filtered[hi], e.key === 'Enter');
      return;
    }
    if (!open && canSearch && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openList(e.key);
      return;
    }
    if (!open) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      return;
    }
    handleOpenKeys(e);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        autoFocus={autoFocus}
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onButtonKeyDown}
        className={`${className} flex items-center justify-between gap-2 text-left`}
      >
        <span className={`truncate ${selected ? '' : 'text-slate-500 dark:text-slate-400'}`}>
          {selected ? selected.label : options.length ? placeholder : (emptyText ?? placeholder)}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
      </button>
      {open && pos && options.length > 0 && createPortal(
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          style={{ position: 'fixed', left: pos.left, top: pos.top, width: pos.width }}
          className="z-[70] flex max-h-64 flex-col overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm shadow-xl"
        >
          {canSearch && (
            <div className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-1.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  placeholder="Type to search…"
                  aria-label={`Search ${ariaLabel}`}
                  onChange={(e) => {
                    const nextQ = e.target.value;
                    setQuery(nextQ);
                    const q = nextQ.trim().toLowerCase();
                    const nextList = q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : options;
                    setHi(nextAvailable(nextList, 0, 1));
                  }}
                  onKeyDown={handleOpenKeys}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 py-1 pl-7 pr-2 text-xs outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          )}
          <div ref={scrollRef} className="overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">No matches</div>
            ) : filtered.map((o, k) => (
              <React.Fragment key={o.value}>
                {o.group && (k === 0 || filtered[k - 1].group !== o.group) && (
                  <div className="px-3 pt-1.5 pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                    {o.group}
                  </div>
                )}
                <div
                  data-i={k}
                  role="option"
                  aria-disabled={o.disabled}
                  aria-selected={k === hi && !o.disabled}
                  onMouseDown={(e) => { e.preventDefault(); pick(o, false); }}
                  onMouseMove={() => { if (!o.disabled && hi !== k) setHi(k); }}
                  className={`px-3 py-2 ${o.disabled ? 'cursor-not-allowed text-slate-400 dark:text-slate-600' : `cursor-pointer ${k === hi ? 'bg-indigo-600 text-white' : 'text-slate-800 dark:text-slate-200'}`}`}
                >
                  {o.label}
                </div>
              </React.Fragment>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
