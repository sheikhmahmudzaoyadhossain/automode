import { useState, type FormEvent } from 'react';
import { Clock, ExternalLink, Film, Save, Share2 } from 'lucide-react';
import type { AutomationSettings, FbReelHistoryItem } from '../types/automation';

interface FacebookViewProps {
  settings: AutomationSettings | null;
  history: FbReelHistoryItem[];
  onSaveFbSettings: (patch: Partial<AutomationSettings>) => Promise<void>;
}

export function FacebookView({
  settings,
  history,
  onSaveFbSettings,
}: FacebookViewProps) {
  const [enabled, setEnabled] = useState(settings?.fb_reels_enabled ?? false);
  const [times, setTimes] = useState(
    settings?.fb_reels_times || '11:00,16:00,20:30,23:30'
  );
  const [source, setSource] = useState<'safe_photos' | 'website_thumbs'>(
    settings?.fb_reels_source || 'safe_photos'
  );
  const [pageUrl, setPageUrl] = useState(
    settings?.fb_page_url || 'https://www.facebook.com/dekhbinaki'
  );
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveFbSettings({
        fb_reels_enabled: enabled,
        fb_reels_times: times.trim() || '11:00,16:00,20:30,23:30',
        fb_reels_source: source,
        fb_page_url: pageUrl.trim() || 'https://www.facebook.com/dekhbinaki',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/15 text-blue-400 ring-1 ring-blue-500/30">
              <Share2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Facebook Page Auto-Reels</h2>
              <p className="text-xs text-slate-400">
                Policy-safe 9:16 Image-to-Reels generator &amp; Playwright publisher (first-comment links).
              </p>
            </div>
          </div>

          <label
            className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
              enabled
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-700 bg-[#090d16] text-slate-400'
            }`}
          >
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
            {enabled ? 'Auto-Reels ON' : 'Auto-Reels OFF'}
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Facebook Page URL
            </label>
            <input
              type="url"
              required
              value={pageUrl}
              onChange={(e) => setPageUrl(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Image Source (SFW Guard Active)
            </label>
            <select
              value={source}
              onChange={(e) =>
                setSource(e.target.value as 'safe_photos' | 'website_thumbs')
              }
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            >
              <option value="safe_photos">Safe Photos Folder (assets/safe_photos/)</option>
              <option value="website_thumbs">Website Safe Thumbnails (SFW Filtered)</option>
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-300">
            <Clock className="h-3.5 w-3.5 text-emerald-400" />
            Daily Posting Schedule (4 Reels/day BST, comma-separated)
          </label>
          <input
            type="text"
            required
            value={times}
            onChange={(e) => setTimes(e.target.value)}
            placeholder="11:00,16:00,20:30,23:30"
            className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-sm text-white outline-none focus:border-emerald-500"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Run <code className="text-slate-300">worker/install_fb_reels_schedule.ps1</code> once
            on Windows to register the 4 daily Task Scheduler triggers.
          </p>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save Auto-Reels Settings'}
        </button>
      </form>

      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-4">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-blue-400" />
            <h3 className="text-sm font-bold text-white">
              Reels Queue &amp; Published History ({history.length})
            </h3>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800/80 bg-[#0b1120] text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-4 py-3">Hook Text</th>
                <th className="px-4 py-3">First Comment Link</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3 text-right">Reel</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {history.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    No Reels published yet. Drop SFW images into <code className="text-slate-300">assets/safe_photos/</code> and run <code className="text-slate-300">worker/fb_reels_worker.py</code>.
                  </td>
                </tr>
              ) : (
                history.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-800/25">
                    <td className="px-4 py-3 font-medium text-slate-200">{item.hook_text}</td>
                    <td className="max-w-[200px] truncate px-4 py-3 font-mono text-[11px] text-emerald-400">
                      {item.first_comment_url}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                          item.status === 'published'
                            ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                            : item.status === 'failed'
                            ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                            : 'border-amber-500/30 bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-400">
                      {new Date(item.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {item.fb_reel_url ? (
                        <a
                          href={item.fb_reel_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-blue-400 hover:underline"
                        >
                          View <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
