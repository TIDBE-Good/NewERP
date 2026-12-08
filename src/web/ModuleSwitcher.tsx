import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Factory, LayoutGrid, ShoppingBag } from 'lucide-react';

/** The big areas of the ERP. Each module has its own set of tabs and pages. */
export type ModuleId = 'purchase' | 'production';

export const MODULES: { id: ModuleId; label: string; sub: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'purchase', label: 'Purchase', sub: 'Buying, receiving, stock, sales, reports', icon: ShoppingBag },
  { id: 'production', label: 'Production', sub: 'Buying → Stock → Sales → GST', icon: Factory },
];

const KEY = 'erp.module';

export function getModule(): ModuleId {
  const m = localStorage.getItem(KEY);
  return MODULES.some((x) => x.id === m) ? (m as ModuleId) : 'purchase';
}

export function setModuleStored(m: ModuleId) {
  localStorage.setItem(KEY, m);
}

/** Dropdown at the right end of the tab bar to switch between modules. */
export function ModuleSwitcher({ value, onChange }: { value: ModuleId; onChange: (m: ModuleId) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = MODULES.find((m) => m.id === value) ?? MODULES[0];
  const Icon = current.icon;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <div ref={box} className="relative shrink-0 self-center">
      <button type="button" onClick={() => setOpen(!open)} aria-haspopup="listbox" aria-expanded={open} title="Change module"
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800">
        <LayoutGrid className="h-4 w-4 text-slate-400" />
        <span className="hidden text-slate-500 dark:text-slate-400 sm:inline">Module:</span>
        <Icon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
        <span>{current.label}</span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>
      {open && (
        <ul role="listbox" aria-label="Modules"
          className="absolute right-0 z-40 mt-1 w-64 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-xl dark:border-slate-700 dark:bg-slate-900">
          {MODULES.map((m) => {
            const MIcon = m.icon;
            const active = m.id === value;
            return (
              <li key={m.id} role="option" aria-selected={active}>
                <button type="button" onClick={() => { setOpen(false); if (!active) onChange(m.id); }}
                  className={`flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 ${active ? 'bg-indigo-50/60 dark:bg-indigo-950/40' : ''}`}>
                  <MIcon className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-800 dark:text-slate-100">{m.label}</span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">{m.sub}</span>
                  </span>
                  {active && <Check className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
