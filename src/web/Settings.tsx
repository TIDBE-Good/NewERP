import React from 'react';
import { ArrowLeft, ChevronRight, MessageCircle, UsersRound } from 'lucide-react';
import { StaffLogins } from './StaffLogins';
import { WhatsAppSettings } from './WhatsAppSettings';

/** Pages inside the Settings tab. Add new ones here. */
export type SettingsSection = 'staff' | 'whatsapp';

const SECTIONS: { id: SettingsSection; label: string; sub: string; icon: React.ComponentType<{ className?: string }>; tone: string }[] = [
  { id: 'staff', label: 'Staff logins', sub: 'Give employees a username, password, role and the tabs they can open', icon: UsersRound,
    tone: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300' },
  { id: 'whatsapp', label: 'WhatsApp settings', sub: 'Link your own WhatsApp by scanning a QR code', icon: MessageCircle,
    tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' },
];

export const settingsSectionInfo = (id: SettingsSection) => SECTIONS.find((s) => s.id === id)!;

/** Settings tab: a list of settings pages; picking one opens it. `allowed` = the pages this person may open. */
export function SettingsPage({ section, allowed, onOpen, notify }: {
  section: SettingsSection | null;
  allowed: SettingsSection[];
  onOpen: (s: SettingsSection | null) => void;
  notify: (m: string) => void;
}) {
  if (section && allowed.includes(section)) {
    return (
      <div className="space-y-4">
        <button type="button" data-esc-back onClick={() => onOpen(null)} title="Back to Settings (Esc)" aria-label="Back to Settings"
          className="print:hidden inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800">
          <ArrowLeft className="h-4 w-4" /> Back to Settings
        </button>
        {section === 'staff' && <StaffLogins notify={notify} />}
        {section === 'whatsapp' && <WhatsAppSettings notify={notify} />}
      </div>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {SECTIONS.filter((s) => allowed.includes(s.id)).map((s) => {
        const Icon = s.icon;
        return (
          <button key={s.id} type="button" onClick={() => onOpen(s.id)}
            className="group flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-4 text-left shadow-sm transition-colors hover:border-indigo-400 hover:bg-indigo-50/40 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-500 dark:hover:bg-indigo-950/30">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-md ${s.tone}`}>
              <Icon className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">{s.label}</span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">{s.sub}</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-colors group-hover:text-indigo-500" />
          </button>
        );
      })}
    </div>
  );
}
