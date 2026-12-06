import { useState, type ChangeEvent, type FormEvent } from 'react';
import { CheckCircle2, Database, Hash, LogOut, RefreshCw, Save, Upload, XCircle } from 'lucide-react';
import { callApi } from '../lib/supabase';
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
  // Branding
  const [siteName, setSiteName] = useState(settings?.site_name || 'AutoMode');
  const [siteLogoUrl, setSiteLogoUrl] = useState(settings?.site_logo_url || '');
  const [savingBranding, setSavingBranding] = useState(false);

  // Destination Supabase Connection
  const [destSiteUrl, setDestSiteUrl] = useState(
    settings?.dest_site_url || 'https://dekhbi-naki.pages.dev'
  );
  const [destSupabaseUrl, setDestSupabaseUrl] = useState(
    settings?.dest_supabase_url || ''
  );
  const [destSupabaseKey, setDestSupabaseKey] = useState(
    settings?.dest_supabase_service_key || ''
  );
  const [savingDest, setSavingDest] = useState(false);
  const [testingDest, setTestingDest] = useState(false);
  const [destStatus, setDestStatus] = useState<'idle' | 'connected' | 'error'>('idle');
  const [destMsg, setDestMsg] = useState<string | null>(null);

  // Stage Automation Toggles
  const [masterAuto, setMasterAuto] = useState(settings?.master_auto_mode ?? true);
  const [autoScrape, setAutoScrape] = useState(settings?.auto_scrape ?? true);
  const [autoUpload, setAutoUpload] = useState(settings?.auto_upload ?? true);
  const [autoLink, setAutoLink] = useState(settings?.auto_link ?? true);
  const [autoTelegram, setAutoTelegram] = useState(settings?.auto_telegram ?? true);
  const [skipDuplicates, setSkipDuplicates] = useState(settings?.skip_duplicates ?? true);
  const [intervalMins, setIntervalMins] = useState(
    String(settings?.scan_interval_minutes ?? 30)
  );
  const [savingAuto, setSavingAuto] = useState(false);

  // Viral Hashtag Engine
  const [autoHashtags, setAutoHashtags] = useState(
    settings?.auto_hashtags_enabled ?? true
  );
  const [hashtagCount, setHashtagCount] = useState(
    String(settings?.hashtag_count ?? 5)
  );
  const [seedKeywords, setSeedKeywords] = useState(
    settings?.hashtag_seed_keywords ?? ''
  );
  const [savingHashtags, setSavingHashtags] = useState(false);
  const [sampleHook, setSampleHook] = useState('আজকের ভাইরাল লুক 🔥');
  const [previewPlatform, setPreviewPlatform] = useState<'facebook' | 'instagram'>(
    'instagram'
  );
  const [testingHashtags, setTestingHashtags] = useState(false);
  const [previewTags, setPreviewTags] = useState<string[] | null>(null);
  const [previewSource, setPreviewSource] = useState<string | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);

  const handleLogoFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      const dataUrl = reader.result;
      if (settings?.r2_enabled) {
        try {
          const res = await callApi<{ ok: boolean; publicUrl: string }>(
            '/api/r2-upload',
            {
              dataUrl,
              folder: 'branding',
              oldUrl: siteLogoUrl,
            }
          );
          setSiteLogoUrl(res.publicUrl);
          return;
        } catch {
          // Fall back to base64 if R2 upload fails
        }
      }
      setSiteLogoUrl(dataUrl);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSaveBranding = async (e: FormEvent) => {
    e.preventDefault();
    setSavingBranding(true);
    try {
      await onSaveSettings({
        site_name: siteName.trim() || 'AutoMode',
        site_logo_url: siteLogoUrl,
      });
    } finally {
      setSavingBranding(false);
    }
  };

  const handleSaveDestination = async (e: FormEvent) => {
    e.preventDefault();
    setSavingDest(true);
    try {
      await onSaveSettings({
        dest_site_url: destSiteUrl.trim().replace(/\/+$/, ''),
        dest_supabase_url: destSupabaseUrl.trim().replace(/\/+$/, ''),
        dest_supabase_service_key: destSupabaseKey.trim(),
      });
    } finally {
      setSavingDest(false);
    }
  };

  const handleTestDestination = async () => {
    setTestingDest(true);
    setDestStatus('idle');
    setDestMsg(null);
    try {
      await callApi('/api/test-destination', {
        dest_supabase_url: destSupabaseUrl.trim(),
        dest_supabase_service_key: destSupabaseKey.trim(),
      });
      setDestStatus('connected');
      setDestMsg('Verified connection to destination videos table.');
    } catch (err) {
      setDestStatus('error');
      setDestMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingDest(false);
    }
  };

  const handleSaveHashtags = async (e: FormEvent) => {
    e.preventDefault();
    setSavingHashtags(true);
    try {
      await onSaveSettings({
        auto_hashtags_enabled: autoHashtags,
        hashtag_count: Math.min(10, Math.max(1, Number(hashtagCount) || 5)),
        hashtag_seed_keywords: seedKeywords.trim(),
      });
    } finally {
      setSavingHashtags(false);
    }
  };

  const handleTestHashtags = async () => {
    setTestingHashtags(true);
    setPreviewErr(null);
    try {
      const res = await callApi<{
        ok: boolean;
        hashtags: string[];
        source: string;
      }>('/api/research-hashtags', {
        hookText: sampleHook.trim() || 'Daily Trending Reel',
        seedKeywords: seedKeywords.trim(),
        count: Math.min(10, Math.max(1, Number(hashtagCount) || 5)),
        platform: previewPlatform,
      });
      setPreviewTags(res.hashtags || []);
      setPreviewSource(res.source || 'curated');
    } catch (err) {
      setPreviewErr(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingHashtags(false);
    }
  };

  const handleSaveAutomation = async (e: FormEvent) => {
    e.preventDefault();
    setSavingAuto(true);
    try {
      await onSaveSettings({
        master_auto_mode: masterAuto,
        auto_scrape: autoScrape,
        auto_upload: autoUpload,
        auto_link: autoLink,
        auto_telegram: autoTelegram,
        skip_duplicates: skipDuplicates,
        scan_interval_minutes: Math.max(Number(intervalMins) || 30, 5),
      });
    } finally {
      setSavingAuto(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Branding Card */}
      <form
        onSubmit={handleSaveBranding}
        className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
      >
        <h2 className="text-sm font-bold text-white">Branding</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Dashboard Website Name
            </label>
            <input
              type="text"
              required
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              placeholder="AutoMode"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Custom Logo
            </label>
            <div className="flex items-center gap-3">
              {siteLogoUrl && (
                <img
                  src={siteLogoUrl}
                  alt="Logo preview"
                  className="h-10 w-10 rounded-xl border border-slate-700 object-cover"
                />
              )}
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700">
                <Upload className="h-3.5 w-3.5 text-emerald-400" />
                Upload Logo
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleLogoFile}
                  className="hidden"
                />
              </label>
              {siteLogoUrl && (
                <button
                  type="button"
                  onClick={() => setSiteLogoUrl('')}
                  className="text-xs text-slate-400 hover:text-rose-400"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>
        <button
          type="submit"
          disabled={savingBranding}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
        >
          <Save className="h-3.5 w-3.5" />
          {savingBranding ? 'Saving...' : 'Save Branding'}
        </button>
      </form>

      {/* Destination Website & Supabase Connection Card */}
      <form
        onSubmit={handleSaveDestination}
        className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-white">
              Destination Website &amp; Supabase Connection
            </h2>
          </div>
          {destStatus === 'connected' && (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Connected
            </span>
          )}
          {destStatus === 'error' && (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-bold text-rose-300">
              <XCircle className="h-3.5 w-3.5" />
              Failed
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Destination Site URL
            </label>
            <input
              type="url"
              required
              value={destSiteUrl}
              onChange={(e) => setDestSiteUrl(e.target.value)}
              placeholder="https://dekhbi-naki.pages.dev"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Destination Supabase URL
            </label>
            <input
              type="url"
              required
              value={destSupabaseUrl}
              onChange={(e) => setDestSupabaseUrl(e.target.value)}
              placeholder="https://davrukfrgzfymxbcvdql.supabase.co"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-300">
            Destination Supabase Service Role Key (stored securely in Settings)
          </label>
          <input
            type="password"
            required
            value={destSupabaseKey}
            onChange={(e) => setDestSupabaseKey(e.target.value)}
            placeholder="eyJhbGciOi..."
            className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
          />
        </div>

        {destMsg && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              destStatus === 'connected'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
            }`}
          >
            {destMsg}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={savingDest}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {savingDest ? 'Saving...' : 'Save Destination'}
          </button>
          <button
            type="button"
            disabled={testingDest}
            onClick={handleTestDestination}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
          >
            {testingDest ? 'Testing...' : 'Test Connection'}
          </button>
        </div>
      </form>

      {/* Stage & Master Automation Controls */}
      <form
        onSubmit={handleSaveAutomation}
        className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
      >
        <h2 className="text-sm font-bold text-white">Automation Controls</h2>

        <div className="space-y-3">
          {[
            {
              label: `Master Auto Mode (${intervalMins || 30}-Min Background Pipeline)`,
              checked: masterAuto,
              onChange: setMasterAuto,
            },
            {
              label: 'Stage 1 — Scraper (Auto-Scan Sources)',
              checked: autoScrape,
              onChange: setAutoScrape,
            },
            {
              label: 'Stage 2 — Auto Uploader (Push to Destination Supabase)',
              checked: autoUpload,
              onChange: setAutoUpload,
            },
            {
              label: 'Stage 3 — Direct Links (Auto-Approve /v/:id Links)',
              checked: autoLink,
              onChange: setAutoLink,
            },
            {
              label: 'Stage 4 — Telegram Bot (Auto-Post Approved Links)',
              checked: autoTelegram,
              onChange: setAutoTelegram,
            },
            {
              label: 'Strict Duplicate Prevention (Skip Scraped History)',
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

        <div className="w-full sm:max-w-xs">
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
          disabled={savingAuto}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
        >
          <Save className="h-3.5 w-3.5" />
          {savingAuto ? 'Saving...' : 'Save Settings'}
        </button>
      </form>

      {/* Viral Hashtag Research & Auto-Append Engine */}
      <form
        onSubmit={handleSaveHashtags}
        className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Hash className="h-4 w-4 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold text-white">
                Viral Hashtag Research &amp; Auto-Append
              </h2>
              <p className="text-xs text-slate-400">
                Automatically researches &amp; appends high-reach tags to Facebook &amp; Instagram Reels.
              </p>
            </div>
          </div>

          <label
            className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
              autoHashtags
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-700 bg-[#090d16] text-slate-400'
            }`}
          >
            <input
              type="checkbox"
              checked={autoHashtags}
              onChange={(e) => setAutoHashtags(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
            {autoHashtags ? 'Auto-Hashtags ON' : 'Auto-Hashtags OFF'}
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Hashtags Per Reel (1–10, recommended 4–6)
            </label>
            <input
              type="number"
              min={1}
              max={10}
              value={hashtagCount}
              onChange={(e) => setHashtagCount(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Seed / Niche Keywords (optional, comma-separated)
            </label>
            <input
              type="text"
              value={seedKeywords}
              onChange={(e) => setSeedKeywords(e.target.value)}
              placeholder="e.g. bangla, fashion, glam, aesthetic"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#090d16] p-3.5">
          <div className="text-xs font-semibold text-slate-200">
            Live Hashtag Research Preview
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={sampleHook}
              onChange={(e) => setSampleHook(e.target.value)}
              placeholder="Enter sample Reel hook text..."
              className="flex-1 rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
            />
            <select
              value={previewPlatform}
              onChange={(e) =>
                setPreviewPlatform(e.target.value as 'facebook' | 'instagram')
              }
              className="rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
            >
              <option value="instagram">Instagram</option>
              <option value="facebook">Facebook</option>
            </select>
            <button
              type="button"
              disabled={testingHashtags}
              onClick={() => void handleTestHashtags()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/25 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${testingHashtags ? 'animate-spin' : ''}`} />
              {testingHashtags ? 'Researching...' : 'Test Research'}
            </button>
          </div>

          {previewErr && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {previewErr}
            </div>
          )}

          {previewTags && (
            <div className="space-y-1.5 pt-1">
              <div className="flex flex-wrap gap-1.5">
                {previewTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300"
                  >
                    {tag}
                  </span>
                ))}
              </div>
              <div className="text-[10px] text-slate-500">
                Source: {previewSource} • Ready to append automatically before publish
              </div>
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={savingHashtags}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
        >
          <Save className="h-3.5 w-3.5" />
          {savingHashtags ? 'Saving...' : 'Save Hashtag Settings'}
        </button>
      </form>

      {/* Account Sign Out */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white">Signed in as</div>
          <div className="truncate text-xs text-slate-400">{userEmail}</div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/15 px-4 py-2.5 text-xs font-bold text-rose-300 hover:bg-rose-500/25 sm:w-auto sm:py-2"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );
}
