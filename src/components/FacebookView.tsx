import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Clock, ExternalLink, Film, FolderSync, ImagePlus, Plus, RefreshCw, Save, Share2, Trash2, UploadCloud } from 'lucide-react';
import type { AutomationSettings, FbReelHistoryItem, SafePhotoSyncItem } from '../types/automation';

interface FacebookViewProps {
  settings: AutomationSettings | null;
  history: FbReelHistoryItem[];
  safePhotos: SafePhotoSyncItem[];
  onSaveFbSettings: (patch: Partial<AutomationSettings>) => Promise<void>;
  onUploadSafePhotos: (files: File[]) => Promise<void>;
  onDeleteSafePhoto: (id: string) => Promise<void>;
  onSyncSafePhotos: () => Promise<void>;
  onTriggerPhotoScrape: (urls: string[]) => Promise<void>;
  onManualPostReel: () => Promise<void>;
  onDeleteReelHistory: (id: string) => Promise<void>;
}

function resolveHistoryThumbnail(
  imageUrl: string | undefined,
  sourceKey: string | undefined,
  safePhotos: SafePhotoSyncItem[]
): string | null {
  const raw = (imageUrl || '').trim();
  if (/^https?:\/\//i.test(raw)) return raw;

  const byName = new Map(safePhotos.map((p) => [p.filename, p.r2_url]));
  if (raw) {
    const parts = raw.split(/\s+\+\s+/).map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      const hit = byName.get(part);
      if (hit) return hit;
    }
  }

  if (sourceKey?.startsWith('safe_pair:')) {
    const base = sourceKey.slice('safe_pair:'.length).trim().toLowerCase();
    const matched = safePhotos.find((p) => p.filename.toLowerCase().startsWith(base));
    if (matched) return matched.r2_url;
  }
  return null;
}

export function FacebookView({
  settings,
  history,
  safePhotos,
  onSaveFbSettings,
  onUploadSafePhotos,
  onDeleteSafePhoto,
  onSyncSafePhotos,
  onTriggerPhotoScrape,
  onManualPostReel,
  onDeleteReelHistory,
}: FacebookViewProps) {
  const [enabled, setEnabled] = useState(settings?.fb_reels_enabled ?? false);
  const [times, setTimes] = useState(
    settings?.fb_reels_times || '11:00,16:00,20:30,23:30'
  );
  const [source, setSource] = useState<'safe_photos' | 'website_thumbs'>(
    settings?.fb_reels_source === 'website_thumbs' ? 'website_thumbs' : 'safe_photos'
  );
  const [pageUrl, setPageUrl] = useState(
    settings?.fb_page_url || 'https://www.facebook.com/dekhbinaki'
  );
  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [savedSources, setSavedSources] = useState<string[]>(
    Array.isArray(settings?.fb_photo_sources) ? settings.fb_photo_sources : []
  );
  const [autoCollectEnabled, setAutoCollectEnabled] = useState(
    settings?.fb_photo_auto_enabled ?? false
  );
  const [intervalHours, setIntervalHours] = useState(
    String(settings?.fb_photo_interval_hours ?? 6)
  );
  const [saving, setSaving] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [postingNow, setPostingNow] = useState(false);
  const [scraping, setScraping] = useState(false);
  const [uploadingSafe, setUploadingSafe] = useState(false);
  const [syncingSafe, setSyncingSafe] = useState(false);
  const [deletingSafeId, setDeletingSafeId] = useState<string | null>(null);
  const [deletingHistoryId, setDeletingHistoryId] = useState<string | null>(null);
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});
  const [dragOverSafe, setDragOverSafe] = useState(false);
  const safeFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleSafeFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const valid = Array.from(fileList).filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f.name));
    if (valid.length === 0) return;
    setUploadingSafe(true);
    try {
      await onUploadSafePhotos(valid);
    } finally {
      setUploadingSafe(false);
      if (safeFileInputRef.current) safeFileInputRef.current.value = '';
    }
  };

  const handleSafeDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverSafe(false);
    await handleSafeFilesSelected(e.dataTransfer.files);
  };

  const handleSafeDelete = async (id: string) => {
    setDeletingSafeId(id);
    try {
      await onDeleteSafePhoto(id);
    } finally {
      setDeletingSafeId(null);
    }
  };

  const handleSafeSync = async () => {
    setSyncingSafe(true);
    try {
      await onSyncSafePhotos();
    } finally {
      setSyncingSafe(false);
    }
  };

  const handleDeleteHistory = async (id: string) => {
    setDeletingHistoryId(id);
    try {
      await onDeleteReelHistory(id);
    } finally {
      setDeletingHistoryId(null);
    }
  };

  useEffect(() => {
    if (!settings) return;
    setSavedSources(Array.isArray(settings.fb_photo_sources) ? settings.fb_photo_sources : []);
    setAutoCollectEnabled(settings.fb_photo_auto_enabled ?? false);
    setIntervalHours(String(settings.fb_photo_interval_hours ?? 6));
  }, [settings]);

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

  const handleAddSourceUrl = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newSourceUrl.trim();
    if (!cleaned) return;
    if (savedSources.includes(cleaned)) {
      setNewSourceUrl('');
      return;
    }
    const next = [...savedSources, cleaned];
    setSavedSources(next);
    setNewSourceUrl('');
    await onSaveFbSettings({ fb_photo_sources: next });
  };

  const handleRemoveSourceUrl = async (urlToRemove: string) => {
    const next = savedSources.filter((u) => u !== urlToRemove);
    setSavedSources(next);
    await onSaveFbSettings({ fb_photo_sources: next });
  };

  const handleToggleAutoCollect = async (nextVal: boolean) => {
    setAutoCollectEnabled(nextVal);
    await onSaveFbSettings({
      fb_photo_auto_enabled: nextVal,
      fb_photo_interval_hours: Math.max(1, Number(intervalHours) || 6),
    });
  };

  const handleSaveSchedule = async () => {
    setSavingSchedule(true);
    try {
      await onSaveFbSettings({
        fb_photo_auto_enabled: autoCollectEnabled,
        fb_photo_interval_hours: Math.max(1, Number(intervalHours) || 6),
      });
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleCollectSubmit = async () => {
    if (savedSources.length === 0) return;
    setScraping(true);
    try {
      await onTriggerPhotoScrape(savedSources);
    } finally {
      setScraping(false);
    }
  };

  const isManualPending =
    settings?.manual_reel_trigger === 'facebook' ||
    settings?.manual_reel_trigger === 'both';

  const handleManualPost = async () => {
    setPostingNow(true);
    try {
      await onManualPostReel();
    } finally {
      setPostingNow(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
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
              <option value="safe_photos">Safe Photos Folder (safe_photos/)</option>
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

        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Auto-Reels Settings'}
          </button>

          <button
            type="button"
            disabled={postingNow || isManualPending}
            onClick={() => void handleManualPost()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-blue-500/40 bg-blue-500/15 px-4 py-2.5 text-xs font-bold text-blue-300 hover:bg-blue-500/25 disabled:opacity-60 sm:w-auto sm:py-2"
          >
            {postingNow || isManualPending ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Share2 className="h-3.5 w-3.5" />
            )}
            {postingNow || isManualPending ? 'Posting Next Reel...' : 'Post Now (Next Photo)'}
          </button>

          <button
            type="button"
            onClick={() =>
              void onSaveFbSettings({
                auto_hashtags_enabled: !(settings?.auto_hashtags_enabled ?? true),
              })
            }
            className={`inline-flex w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition sm:w-auto ${
              settings?.auto_hashtags_enabled ?? true
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-700 bg-[#090d16] text-slate-400'
            }`}
          >
            # Auto-Hashtags {settings?.auto_hashtags_enabled ?? true ? 'ON' : 'OFF'} ({settings?.hashtag_count ?? 5})
          </button>
        </div>
      </form>

      <div className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
              <FolderSync className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">
                Safe Photos Folder ({safePhotos.length})
              </h3>
              <p className="text-xs text-slate-400">
                Two-way synced with <code className="text-slate-300">safe_photos/</code> via Cloudflare R2. Supports paired Bangla &amp; English transforms (<code className="text-slate-300">ভার্সন 1/2</code>, <code className="text-slate-300">_v1/_v2</code>).
              </p>
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <button
              type="button"
              disabled={syncingSafe}
              onClick={() => void handleSafeSync()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-[#090d16] px-3.5 py-2 text-xs font-bold text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-60 sm:flex-none"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingSafe ? 'animate-spin text-emerald-400' : ''}`} />
              {syncingSafe ? 'Syncing...' : 'Sync'}
            </button>

            <button
              type="button"
              disabled={uploadingSafe}
              onClick={() => safeFileInputRef.current?.click()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-60 sm:flex-none"
            >
              {uploadingSafe ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UploadCloud className="h-3.5 w-3.5" />
              )}
              {uploadingSafe ? 'Uploading...' : 'Select / Upload Photos'}
            </button>
          </div>
          <input
            ref={safeFileInputRef}
            type="file"
            multiple
            accept=".jpg,.jpeg,.png,.webp"
            onChange={(e) => void handleSafeFilesSelected(e.target.files)}
            className="hidden"
          />
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOverSafe(true);
          }}
          onDragLeave={() => setDragOverSafe(false)}
          onDrop={(e) => void handleSafeDrop(e)}
          className={`rounded-xl border-2 border-dashed p-5 text-center transition ${
            dragOverSafe
              ? 'border-emerald-400 bg-emerald-500/10 text-emerald-200'
              : 'border-slate-700/80 bg-[#090d16] text-slate-400'
          }`}
        >
          <UploadCloud className="mx-auto mb-2 h-6 w-6 text-emerald-400" />
          <p className="text-xs font-medium text-slate-200">
            Drag &amp; drop <code className="text-emerald-300">.jpg</code>, <code className="text-emerald-300">.jpeg</code>, <code className="text-emerald-300">.png</code>, or <code className="text-emerald-300">.webp</code> photos here
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Bangla &amp; English filenames (e.g. <code className="text-slate-300">ছবি 1 - ভার্সন 1.jpg</code>) are preserved and synced to local <code className="text-slate-300">safe_photos/</code>.
          </p>
        </div>

        {safePhotos.length === 0 ? (
          <div className="rounded-xl border border-slate-800/70 bg-[#090d16] px-4 py-6 text-center text-xs text-slate-500">
            No synced photos yet. Upload above or run <code className="text-slate-300">python worker/sync_safe_photos.py</code> to push local <code className="text-slate-300">safe_photos/</code> files.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {safePhotos.map((item) => (
              <div
                key={item.id}
                className="group relative overflow-hidden rounded-xl border border-slate-800 bg-[#090d16]"
              >
                <div className="aspect-[4/5] w-full overflow-hidden bg-slate-950">
                  <img
                    src={item.r2_url}
                    alt={item.filename}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                </div>
                <div className="flex items-center justify-between gap-1.5 p-2">
                  <p className="min-w-0 truncate text-[11px] font-medium text-slate-200" title={item.filename}>
                    {item.filename}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleSafeDelete(item.id)}
                    disabled={deletingSafeId === item.id}
                    title={`Delete ${item.filename}`}
                    className="shrink-0 rounded-md border border-rose-500/30 bg-rose-500/10 p-1 text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
              <ImagePlus className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Collect Photos from Facebook Page</h3>
              <p className="text-xs text-slate-400">
                Collects unique photos from configured Facebook Pages and sends them to <strong>Gemini AI</strong> to clean &amp; generate 2 versions (<code className="text-slate-300">ভার্সন 1</code> &amp; <code className="text-slate-300">ভার্সন 2</code>) directly into <strong>Safe Photos Folder</strong>.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                autoCollectEnabled
                  ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700 bg-[#090d16] text-slate-400'
              }`}
            >
              <input
                type="checkbox"
                checked={autoCollectEnabled}
                onChange={(e) => void handleToggleAutoCollect(e.target.checked)}
                className="h-3.5 w-3.5 accent-cyan-500"
              />
              {autoCollectEnabled ? 'Auto-Collect ON' : 'Auto-Collect OFF'}
            </label>

            <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#090d16] px-2.5 py-1 text-xs">
              <span className="text-slate-400">Every</span>
              <input
                type="number"
                min={1}
                max={168}
                value={intervalHours}
                onChange={(e) => setIntervalHours(e.target.value)}
                className="w-12 bg-transparent text-center font-mono text-white outline-none"
              />
              <span className="text-slate-400">hrs</span>
              <button
                type="button"
                onClick={() => void handleSaveSchedule()}
                disabled={savingSchedule}
                className="ml-1 rounded-lg bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-cyan-300 hover:bg-slate-700"
              >
                {savingSchedule ? '...' : 'Save'}
              </button>
            </div>
          </div>
        </div>

        <form onSubmit={handleAddSourceUrl} className="flex flex-col gap-3 sm:flex-row">
          <input
            type="url"
            required
            value={newSourceUrl}
            onChange={(e) => setNewSourceUrl(e.target.value)}
            placeholder="Paste Facebook Page/Profile URL (e.g. https://www.facebook.com/SomePublicPage)"
            className="flex-1 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-4 py-2 text-xs font-bold text-cyan-300 hover:bg-cyan-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Source URL
          </button>
        </form>

        {savedSources.length > 0 ? (
          <div className="space-y-2 rounded-xl border border-slate-800/80 bg-[#090d16] p-3">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
              <span>Saved Facebook Sources ({savedSources.length})</span>
              {settings?.fb_photo_last_run_at && (
                <span>Last cloud run: {new Date(settings.fb_photo_last_run_at).toLocaleString()}</span>
              )}
            </div>
            <div className="space-y-1.5">
              {savedSources.map((srcUrl) => (
                <div
                  key={srcUrl}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/70 bg-[#0f1623] px-3 py-2 text-xs"
                >
                  <span className="truncate font-mono text-slate-200">{srcUrl}</span>
                  <button
                    type="button"
                    onClick={() => void handleRemoveSourceUrl(srcUrl)}
                    title="Remove source URL"
                    className="rounded-md p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            No saved Facebook source URLs yet. Add a Page/Profile URL above so it persists across refreshes.
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => void handleCollectSubmit()}
            disabled={savedSources.length === 0 || scraping || Boolean(settings?.fb_photo_scrape_url?.trim())}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-60 sm:w-auto sm:py-2"
          >
            {scraping || settings?.fb_photo_scrape_url?.trim() ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ImagePlus className="h-3.5 w-3.5" />
            )}
            {scraping || settings?.fb_photo_scrape_url?.trim()
              ? 'Sending to Gemini Cloud...'
              : 'Collect & Send'}
          </button>

          {settings?.fb_photo_scrape_url && (
            <p className="text-[11px] text-cyan-300">
              Running in GitHub Cloud — collecting unique photos &amp; generating Gemini 2-version pairs into Safe Photos Folder...
            </p>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-blue-400" />
            <h3 className="text-sm font-bold text-white">
              Reels Queue &amp; Published History ({history.length})
            </h3>
          </div>
        </div>

        {/* Mobile Stacked Cards */}
        <div className="divide-y divide-slate-800/60 md:hidden">
          {history.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              No Reels published yet. Drop SFW images into <code className="text-slate-300">safe_photos/</code> and run <code className="text-slate-300">worker/fb_reels_worker.py</code>.
            </div>
          ) : (
            history.map((item) => {
              const thumbUrl = !brokenThumbs[item.id]
                ? resolveHistoryThumbnail(item.image_url, item.source_key, safePhotos)
                : null;
              const isFailed = item.status?.toLowerCase() === 'failed';
              return (
                <div key={item.id} className="flex items-start gap-3 p-4">
                  <div className="flex h-16 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-[#090d16]">
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={item.hook_text || 'Reel source'}
                        loading="lazy"
                        onError={() =>
                          setBrokenThumbs((prev) => ({ ...prev, [item.id]: true }))
                        }
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Film className="h-4 w-4 text-slate-500" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <p className="line-clamp-2 text-xs font-medium text-slate-100">
                        {item.hook_text || 'Untitled Reel'}
                      </p>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                          item.status?.toLowerCase() === 'published'
                            ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                            : isFailed
                            ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                            : 'border-amber-500/30 bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                    {item.first_comment_url && (
                      <div className="truncate font-mono text-[11px] text-emerald-400">
                        {item.first_comment_url}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="font-mono text-[10px] text-slate-500">
                        {new Date(item.created_at).toLocaleString()}
                      </span>
                      <div className="flex items-center gap-2">
                        {item.fb_reel_url && (
                          <a
                            href={item.fb_reel_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-400 hover:underline"
                          >
                            View <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {isFailed && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteHistory(item.id)}
                            disabled={deletingHistoryId === item.id}
                            title="Delete failed Reel record"
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            {deletingHistoryId === item.id ? '...' : 'Delete'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800/80 bg-[#0b1120] text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-4 py-3">Photo</th>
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
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No Reels published yet. Drop SFW images into <code className="text-slate-300">safe_photos/</code> and run <code className="text-slate-300">worker/fb_reels_worker.py</code>.
                  </td>
                </tr>
              ) : (
                history.map((item) => {
                  const thumbUrl = !brokenThumbs[item.id]
                    ? resolveHistoryThumbnail(item.image_url, item.source_key, safePhotos)
                    : null;
                  const isFailed = item.status?.toLowerCase() === 'failed';
                  return (
                    <tr key={item.id} className="hover:bg-slate-800/25">
                      <td className="px-4 py-2.5">
                        <div className="flex h-12 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-[#090d16] sm:h-14 sm:w-10">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={item.hook_text || 'Reel source'}
                              loading="lazy"
                              onError={() =>
                                setBrokenThumbs((prev) => ({ ...prev, [item.id]: true }))
                              }
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <Film className="h-4 w-4 text-slate-500" />
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-200">{item.hook_text}</td>
                      <td className="max-w-[200px] truncate px-4 py-3 font-mono text-[11px] text-emerald-400">
                        {item.first_comment_url}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                            item.status?.toLowerCase() === 'published'
                              ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                              : isFailed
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
                        <div className="inline-flex items-center justify-end gap-2">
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
                            !isFailed && <span className="text-slate-600">—</span>
                          )}
                          {isFailed && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteHistory(item.id)}
                              disabled={deletingHistoryId === item.id}
                              title="Delete failed Reel record"
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              {deletingHistoryId === item.id ? '...' : 'Delete'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
