import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Clock, ExternalLink, Film, FolderSync, ImagePlus, Images, Plus, RefreshCw, Save, Share2, Trash2, UploadCloud } from 'lucide-react';
import type { AutomationSettings, FbCollectedPhoto, FbReelHistoryItem, SafePhotoSyncItem } from '../types/automation';

interface FacebookViewProps {
  settings: AutomationSettings | null;
  history: FbReelHistoryItem[];
  safePhotos: SafePhotoSyncItem[];
  collectedPhotos: FbCollectedPhoto[];
  onSaveFbSettings: (patch: Partial<AutomationSettings>) => Promise<void>;
  onUploadSafePhotos: (files: File[]) => Promise<void>;
  onDeleteSafePhoto: (id: string) => Promise<void>;
  onTriggerPhotoScrape: (urls: string[]) => Promise<void>;
  onDeleteCollectedPhoto: (photoId: string) => Promise<void>;
  onClearAllCollectedPhotos: () => Promise<void>;
}

export function FacebookView({
  settings,
  history,
  safePhotos,
  collectedPhotos,
  onSaveFbSettings,
  onUploadSafePhotos,
  onDeleteSafePhoto,
  onTriggerPhotoScrape,
  onDeleteCollectedPhoto,
  onClearAllCollectedPhotos,
}: FacebookViewProps) {
  const [enabled, setEnabled] = useState(settings?.fb_reels_enabled ?? false);
  const [times, setTimes] = useState(
    settings?.fb_reels_times || '11:00,16:00,20:30,23:30'
  );
  const [source, setSource] = useState<'safe_photos' | 'website_thumbs' | 'fb_collected_r2'>(
    settings?.fb_reels_source || 'safe_photos'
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
  const [scraping, setScraping] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [uploadingSafe, setUploadingSafe] = useState(false);
  const [deletingSafeId, setDeletingSafeId] = useState<string | null>(null);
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

  const handleDeletePhoto = async (photoId: string) => {
    setDeletingId(photoId);
    try {
      await onDeleteCollectedPhoto(photoId);
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearAll = async () => {
    setClearingAll(true);
    try {
      await onClearAllCollectedPhotos();
    } finally {
      setClearingAll(false);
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
                setSource(e.target.value as 'safe_photos' | 'website_thumbs' | 'fb_collected_r2')
              }
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            >
              <option value="safe_photos">Safe Photos Folder (assets/safe_photos/)</option>
              <option value="fb_collected_r2">Facebook Collected Photos (R2)</option>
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

      <div className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-6">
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

          <button
            type="button"
            disabled={uploadingSafe}
            onClick={() => safeFileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
          >
            {uploadingSafe ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <UploadCloud className="h-3.5 w-3.5" />
            )}
            {uploadingSafe ? 'Uploading...' : 'Select / Upload Photos'}
          </button>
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

      <div className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
              <ImagePlus className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Collect Photos from Facebook Page</h3>
              <p className="text-xs text-slate-400">
                Runs in <strong>GitHub Cloud</strong> (zero local CPU): scrapes Reels &amp; post photos, erases text/emojis via LaMa AI, enhances to HD, and uploads to Cloudflare R2.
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
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-60"
          >
            {scraping || settings?.fb_photo_scrape_url?.trim() ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ImagePlus className="h-3.5 w-3.5" />
            )}
            {scraping || settings?.fb_photo_scrape_url?.trim()
              ? 'Running in GitHub Cloud...'
              : 'Collect & Clean Photos'}
          </button>

          {settings?.fb_photo_scrape_url && (
            <p className="text-[11px] text-cyan-300">
              Running in GitHub Cloud — LaMa AI cleaning &amp; R2 upload in progress (gallery refreshes automatically when done).
            </p>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-4">
          <div className="flex items-center gap-2">
            <Images className="h-4 w-4 text-cyan-400" />
            <h3 className="text-sm font-bold text-white">
              Collected R2 Photos Gallery ({collectedPhotos.length})
            </h3>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-slate-400">
              {collectedPhotos.filter((p) => !p.used_in_reel).length} Ready
            </span>
            {collectedPhotos.length > 0 && (
              <button
                type="button"
                onClick={handleClearAll}
                disabled={clearingAll}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" />
                {clearingAll ? 'Clearing...' : 'Clear All'}
              </button>
            )}
          </div>
        </div>

        {collectedPhotos.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            No R2 photos collected yet. Paste a Facebook Page URL above and run{' '}
            <code className="text-slate-300">worker/fb_page_photo_scraper.py</code>.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {collectedPhotos.map((photo) => (
              <div
                key={photo.id}
                className="group relative overflow-hidden rounded-xl border border-slate-800 bg-[#090d16]"
              >
                <div className="aspect-[4/5] w-full overflow-hidden bg-slate-950">
                  <img
                    src={photo.r2_url}
                    alt="Collected R2"
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 p-2.5">
                  <div className="min-w-0">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        photo.used_in_reel
                          ? 'border-slate-700 bg-slate-800/70 text-slate-400'
                          : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {photo.used_in_reel ? 'Used' : 'Ready'}
                    </span>
                    <p className="mt-1 truncate text-[10px] text-slate-500" title={photo.source_page_url}>
                      {photo.source_page_url.replace(/^https?:\/\/(www\.)?facebook\.com\//, '')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeletePhoto(photo.id)}
                    disabled={deletingId === photo.id}
                    title="Delete from R2 & Gallery"
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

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
