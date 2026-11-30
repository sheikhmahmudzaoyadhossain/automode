import { useState, type FormEvent } from 'react';
import { LogOut, Save } from 'lucide-react';
import type { AutomationSettings } from '../types/automation';

interface SettingsViewProps {
  settings: AutomationSettings | null;
  userEmail: string;
  onSaveSettings: (patch: Partial<AutomationSettings>) => Promise<void>;
  onLogout: () => Promise<void>;
}

export function SettingsView({
  settings,
  userEmail,
  onSaveSettings,
  onLogout,
}: SettingsViewProps) {
  const [masterAuto, setMasterAuto] = useState(settings?.master_auto_mode ?? true);
  const [autoUpload, setAutoUpload] = useState(settings?.auto_upload ?? true);
  const [autoTelegram, setAutoTelegram] = useState(settings?.auto_telegram ?? true);
  const [skipDuplicates, setSkipDuplicates] = useState(settings?.skip_duplicates ?? true);
  const [intervalMins, setIntervalMins] = useState(
    String(settings?.scan_interval_minutes ?? 30)
  );
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings({
        master_auto_mode: masterAuto,
        auto_upload: autoUpload,
        auto_telegram: autoTelegram,
        skip_duplicates: skipDuplicates,
        scan_interval_minutes: Math.max(Number(intervalMins) || 30, 5),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-6"
      >
        <h2 className="text-sm font-bold text-white">Automation Controls</h2>

        <div className="space-y-3">
          {[
            {
              label: 'Master Auto Mode (30-Min Background Pipeline)',
              checked: masterAuto,
              onChange: setMasterAuto,
            },
            {
              label: 'Auto Upload to Dekhbi-Naki Supabase',
              checked: autoUpload,
              onChange: setAutoUpload,
            },
            {
              label: 'Auto Post to Telegram Channel/Group',
              checked: autoTelegram,
              onChange: setAutoTelegram,
            },
            {
              label: 'Strict Duplicate Prevention (Skip Already Scraped URLs)',
              checked: skipDuplicates,
              onChange: setSkipDuplicates,
            },
          ].map((item) => (
            <label
              key={item.label}
              className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-[#090d16] px-4 py-3 text-xs font-medium text-slate-200"
            >
              <span>{item.label}</span>
              <input
                type="checkbox"
                checked={item.checked}
                onChange={(e) => item.onChange(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
            </label>
          ))}
        </div>

        <div className="max-w-xs">
          <label className="mb-1 block text-xs font-medium text-slate-300">
            Scan Interval (minutes)
          </label>
          <input
            type="number"
            min="5"
            value={intervalMins}
            onChange={(e) => setIntervalMins(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
      </form>

      <div className="flex items-center justify-between rounded-2xl border border-slate-800/80 bg-[#0f1623] p-6">
        <div>
          <div className="text-xs font-semibold text-white">Signed in as</div>
          <div className="text-xs text-slate-400">{userEmail}</div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/15 px-4 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/25"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );
}
