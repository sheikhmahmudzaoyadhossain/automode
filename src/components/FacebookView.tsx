import { useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  Activity,
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  Film,
  FolderSync,
  ImagePlus,
  KeyRound,
  Plus,
  RefreshCw,
  Save,
  Send,
  Share2,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import type {
  AutomationSettings,
  FbReelHistoryItem,
  IgReelHistoryItem,
  ReelDeleteQueueItem,
  SafePhotoSyncItem,
} from '../types/automation';

interface DeleteUnifiedPayload {
  source_key: string;
  fb_history_id: string | null;
  ig_history_id: string | null;
  fb_reel_url: string | null;
  ig_reel_url: string | null;
}

interface FacebookViewProps {
  settings: AutomationSettings | null;
  history: FbReelHistoryItem[];
  igHistory: IgReelHistoryItem[];
  deleteQueue: ReelDeleteQueueItem[];
  safePhotos: SafePhotoSyncItem[];
  onSaveFbSettings: (patch: Partial<AutomationSettings>) => Promise<void>;
  onSyncFromFacebook: (overrides: {
    ig_sync_name: string;
    ig_sync_username: string;
    ig_sync_dp_url: string;
  }) => Promise<void>;
  onUploadSafePhotos: (files: File[]) => Promise<void>;
  onDeleteSafePhoto: (id: string) => Promise<void>;
  onSyncSafePhotos: () => Promise<void>;
  onTriggerPhotoScrape: (urls: string[]) => Promise<void>;
  onManualPostReel: (platform: 'facebook' | 'instagram' | 'both', sourceKey?: string) => Promise<void>;
  onSyncReelsHistory: () => Promise<void>;
  onDeleteUnifiedReel: (payload: DeleteUnifiedPayload) => Promise<void>;
}

interface UnifiedReelRow {
  source_key: string;
  image_url: string;
  hook_text: string;
  first_comment_url: string;
  created_at: string;
  fb: FbReelHistoryItem | null;
  ig: IgReelHistoryItem | null;
}

function resolveHistoryThumbnail(
  imageUrl: string | null | undefined,
  sourceKey: string | null | undefined,
  safePhotos: SafePhotoSyncItem[]
): string | null {
  const raw = (imageUrl || '').trim();
  if (/^https?:\/\//i.test(raw)) return raw;

  if (raw) {
    const firstPart = raw.split('+')[0]?.trim();
    if (firstPart) {
      const exact = safePhotos.find((p) => p.filename === firstPart);
      if (exact?.r2_url) return exact.r2_url;
    }
  }

  const key = (sourceKey || '').trim();
  if (key.startsWith('safe_pair:')) {
    const base = key.slice('safe_pair:'.length).trim().toLowerCase();
    const match = safePhotos.find((p) => p.filename.toLowerCase().startsWith(base));
    if (match?.r2_url) return match.r2_url;
  } else if (key.startsWith('safe_photo:')) {
    const fname = key.slice('safe_photo:'.length).trim();
    const match = safePhotos.find((p) => p.filename === fname);
    if (match?.r2_url) return match.r2_url;
  }

  return null;
}

function renderStatusBadge(
  status: string | null | undefined,
  errorMessage?: string | null
) {
  const s = (status || '').toLowerCase();
  if (s === 'published') {
    return {
      label: 'PUBLISHED',
      classes: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (s === 'failed' && (errorMessage || '').toLowerCase().startsWith('missing on')) {
    return {
      label: 'MISSING',
      classes: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    };
  }
  if (s === 'failed') {
    return {
      label: 'FAILED',
      classes: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
    };
  }
  if (s === 'queued') {
    return {
      label: 'QUEUED',
      classes: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    };
  }
  return {
    label: 'NOT POSTED',
    classes: 'border-slate-700 bg-slate-800/70 text-slate-400',
  };
}

export function FacebookView({
  settings,
  history,
  igHistory,
  deleteQueue,
  safePhotos,
  onSaveFbSettings,
  onSyncFromFacebook,
  onUploadSafePhotos,
  onDeleteSafePhoto,
  onSyncSafePhotos,
  onTriggerPhotoScrape,
  onManualPostReel,
  onSyncReelsHistory,
  onDeleteUnifiedReel,
}: FacebookViewProps) {
  // Instagram settings state
  const [igEnabled, setIgEnabled] = useState(settings?.ig_reels_enabled ?? false);
  const [igTimes, setIgTimes] = useState(
    settings?.ig_reels_times || '11:30,16:30,21:00,23:45'
  );
  const [igSource, setIgSource] = useState<'safe_photos' | 'website_thumbs'>(
    settings?.ig_reels_source === 'website_thumbs' ? 'website_thumbs' : 'safe_photos'
  );
  const [igProfileUrl, setIgProfileUrl] = useState(
    settings?.ig_profile_url || 'https://www.instagram.com/'
  );
  const [igSessionVerified, setIgSessionVerified] = useState(
    settings?.ig_session_verified ?? false
  );
  const [syncName, setSyncName] = useState(settings?.ig_sync_name || '');
  const [syncUsername, setSyncUsername] = useState(settings?.ig_sync_username || '');
  const [syncDpUrl, setSyncDpUrl] = useState(settings?.ig_sync_dp_url || '');
  const [syncingProfile, setSyncingProfile] = useState(false);
  const [savingIg, setSavingIg] = useState(false);

  // Facebook settings state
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
  const [saving, setSaving] = useState(false);

  // Safe photos & photo collector state
  const [uploadingSafe, setUploadingSafe] = useState(false);
  const [syncingSafe, setSyncingSafe] = useState(false);
  const [deletingSafeId, setDeletingSafeId] = useState<string | null>(null);
  const [dragOverSafe, setDragOverSafe] = useState(false);
  const safeFileInputRef = useRef<HTMLInputElement | null>(null);

  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [scraping, setScraping] = useState(false);
  const [autoCollectEnabled, setAutoCollectEnabled] = useState(
    settings?.fb_photo_auto_enabled ?? false
  );
  const [intervalHours, setIntervalHours] = useState(
    String(settings?.fb_photo_interval_hours ?? 6)
  );
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Manual post & unified delete state
  const [togglingMaster, setTogglingMaster] = useState(false);
  const [postingTarget, setPostingTarget] = useState<'facebook' | 'instagram' | 'both' | null>(null);
  const [postingSourceKey, setPostingSourceKey] = useState<string | null>(null);
  const [syncingHistory, setSyncingHistory] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});

  const savedSources = Array.isArray(settings?.fb_photo_sources)
    ? settings.fb_photo_sources
    : [];

  const workerOnline = useMemo(() => {
    if (!settings?.worker_heartbeat_at) return false;
    const ms = new Date(settings.worker_heartbeat_at).getTime();
    return !Number.isNaN(ms) && Date.now() - ms < 90_000;
  }, [settings?.worker_heartbeat_at]);

  const isRowDeleting = (row: UnifiedReelRow): boolean => {
    if (deletingKey === row.source_key) return true;
    const cutoff = Date.now() - 3 * 60 * 1000;
    return deleteQueue.some((d) => {
      if (d.status !== 'pending' && d.status !== 'processing') return false;
      const ts = new Date(d.created_at).getTime();
      if (Number.isNaN(ts) || ts < cutoff) return false;
      if (row.fb?.id && d.fb_history_id === row.fb.id) return true;
      if (row.ig?.id && d.ig_history_id === row.ig.id) return true;
      return d.source_key === row.source_key;
    });
  };

  const unifiedHistory = useMemo<UnifiedReelRow[]>(() => {
    const map = new Map<string, UnifiedReelRow>();

    for (const fb of history) {
      map.set(fb.source_key, {
        source_key: fb.source_key,
        image_url: fb.image_url,
        hook_text: fb.hook_text,
        first_comment_url: fb.first_comment_url,
        created_at: fb.created_at,
        fb,
        ig: null,
      });
    }

    for (const ig of igHistory) {
      const igComment = ig.first_comment || ig.first_comment_url || '';
      const existing = map.get(ig.source_key);
      if (existing) {
        existing.ig = ig;
        if (!existing.image_url && ig.image_url) existing.image_url = ig.image_url;
        if (!existing.first_comment_url && igComment) existing.first_comment_url = igComment;
        if ((!existing.hook_text || existing.hook_text.includes('failed')) && ig.hook_text) {
          existing.hook_text = ig.hook_text;
        }
        if (new Date(ig.created_at).getTime() > new Date(existing.created_at).getTime()) {
          existing.created_at = ig.created_at;
        }
      } else {
        map.set(ig.source_key, {
          source_key: ig.source_key,
          image_url: ig.image_url || '',
          hook_text: ig.hook_text,
          first_comment_url: igComment,
          created_at: ig.created_at,
          fb: null,
          ig,
        });
      }
    }

    return Array.from(map.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }, [history, igHistory]);

  const manualTrigger = (settings?.manual_reel_trigger || '').trim().toLowerCase();
  const manualSourceKey = (settings?.manual_reel_source_key || '').trim();

  const handleSaveIg = async (e: FormEvent) => {
    e.preventDefault();
    setSavingIg(true);
    try {
      await onSaveFbSettings({
        ig_reels_enabled: igEnabled,
        ig_reels_times: igTimes.trim() || '11:30,16:30,21:00,23:45',
        ig_reels_source: igSource,
        ig_profile_url: igProfileUrl.trim() || 'https://www.instagram.com/',
        ig_session_verified: igSessionVerified,
      });
    } finally {
      setSavingIg(false);
    }
  };

  const handleSyncProfile = async () => {
    setSyncingProfile(true);
    try {
      await onSyncFromFacebook({
        ig_sync_name: syncName,
        ig_sync_username: syncUsername,
        ig_sync_dp_url: syncDpUrl,
      });
    } finally {
      setSyncingProfile(false);
    }
  };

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

  const socialMasterEnabled = settings?.social_media_master_enabled !== false;

  const handleToggleMaster = async () => {
    setTogglingMaster(true);
    try {
      await onSaveFbSettings({
        social_media_master_enabled: !socialMasterEnabled,
      });
    } finally {
      setTogglingMaster(false);
    }
  };

  const handleManualPost = async (platform: 'facebook' | 'instagram' | 'both', sourceKey?: string) => {
    setPostingTarget(platform);
    setPostingSourceKey(sourceKey || null);
    try {
      await onManualPostReel(platform, sourceKey);
    } finally {
      setPostingTarget(null);
      setPostingSourceKey(null);
    }
  };

  const handleSafeFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const valid = Array.from(fileList).filter((f) =>
      /\.(jpe?g|png|webp)$/i.test(f.name)
    );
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

  const handleAddSourceUrl = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newSourceUrl.trim();
    if (!cleaned) return;
    if (savedSources.includes(cleaned)) {
      setNewSourceUrl('');
      return;
    }
    await onSaveFbSettings({
      fb_photo_sources: [...savedSources, cleaned],
    });
    setNewSourceUrl('');
  };

  const handleRemoveSourceUrl = async (urlToRemove: string) => {
    await onSaveFbSettings({
      fb_photo_sources: savedSources.filter((u) => u !== urlToRemove),
    });
  };

  const handleToggleAutoCollect = async (next: boolean) => {
    setAutoCollectEnabled(next);
    await onSaveFbSettings({
      fb_photo_auto_enabled: next,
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

  const handleConfirmDeleteRow = async (row: UnifiedReelRow) => {
    setDeletingKey(row.source_key);
    setConfirmDeleteKey(null);
    try {
      await onDeleteUnifiedReel({
        source_key: row.source_key,
        fb_history_id: row.fb?.id ?? null,
        ig_history_id: row.ig?.id ?? null,
        fb_reel_url: row.fb?.fb_reel_url ?? null,
        ig_reel_url: row.ig?.reel_url || row.ig?.ig_reel_url || null,
      });
    } finally {
      setDeletingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Master Social Media Automation + Worker Status + Quick Post Both Bar */}
      <div className="space-y-3">
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-2.5">
            <Activity
              className={`h-4 w-4 shrink-0 ${
                workerOnline ? 'text-emerald-400' : 'text-amber-400'
              }`}
            />
            <div className="text-xs">
              <span className="font-bold text-white">PC Reels Daemon: </span>
              <span className={workerOnline ? 'font-semibold text-emerald-300' : 'font-semibold text-amber-300'}>
                {workerOnline ? 'Online (Ready for Instant Post & Delete)' : 'Offline (Start worker/fb_daemon.py)'}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <button
              type="button"
              disabled={togglingMaster}
              onClick={() => void handleToggleMaster()}
              className={`inline-flex w-full items-center justify-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition disabled:opacity-60 sm:w-auto ${
                socialMasterEnabled
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.2)] hover:bg-emerald-500/25'
                  : 'border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  socialMasterEnabled ? 'animate-pulse bg-emerald-400' : 'bg-rose-400'
                }`}
              />
              {togglingMaster
                ? 'Updating...'
                : `Social Media Master: ${socialMasterEnabled ? 'ON' : 'OFF'}`}
            </button>

            <button
              type="button"
              disabled={!socialMasterEnabled || postingTarget !== null || manualTrigger !== ''}
              onClick={() => void handleManualPost('both')}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-fuchsia-500 to-blue-500 px-4 py-2 text-xs font-bold text-white shadow transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto"
            >
              {postingTarget === 'both' || manualTrigger === 'both' ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {postingTarget === 'both' || manualTrigger === 'both'
                ? 'Posting to IG + FB...'
                : 'Post Now Both'}
            </button>
          </div>
        </div>

        {!socialMasterEnabled && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs font-semibold text-rose-200">
            Social Media Automation is OFF — All scheduled Facebook &amp; Instagram Reels posting and background photo collection are halted.
          </div>
        )}
      </div>

      {/* 1. Instagram Browser Login Session (ABOVE Facebook) */}
      <div className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-fuchsia-500/15 text-fuchsia-400 ring-1 ring-fuchsia-500/30">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">
                Instagram Browser Login Session
              </h2>
              <p className="text-xs text-slate-400">
                Persistent Chrome profile at{' '}
                <code className="text-slate-300">worker/.ig_profile/</code> — log in once
                before enabling Auto-Reels.
              </p>
            </div>
          </div>

          <span
            className={`inline-flex self-start items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold sm:self-auto ${
              igSessionVerified
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {igSessionVerified ? 'Session Ready' : 'Login Setup Needed'}
          </span>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3 text-xs text-slate-300">
          <div className="font-semibold text-slate-200">
            Step 1 — Initialize Instagram Session on PC:
          </div>
          <code className="mt-1.5 block overflow-x-auto rounded-lg bg-slate-950 px-3 py-2 font-mono text-[11px] text-fuchsia-300">
            python worker/ig_session_init.py --login
          </code>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              Verify anytime with{' '}
              <code className="text-slate-300">python worker/ig_session_init.py --check</code>
            </span>
            <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-200">
              <input
                type="checkbox"
                checked={igSessionVerified}
                onChange={(e) => setIgSessionVerified(e.target.checked)}
                className="h-3.5 w-3.5 accent-fuchsia-500"
              />
              Mark Session Verified
            </label>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-800 bg-[#090d16] p-3.5">
          <div>
            <div className="text-xs font-bold text-white">
              Sync Profile From Facebook Page (Name, Username &amp; DP)
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Leave fields blank to auto-detect from{' '}
              <code className="text-slate-300">{pageUrl}</code>, or enter overrides below.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <input
              type="text"
              value={syncName}
              onChange={(e) => setSyncName(e.target.value)}
              placeholder="Override Name (optional)"
              className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-fuchsia-500"
            />
            <input
              type="text"
              value={syncUsername}
              onChange={(e) => setSyncUsername(e.target.value)}
              placeholder="Override Username (optional)"
              className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-fuchsia-500"
            />
            <input
              type="url"
              value={syncDpUrl}
              onChange={(e) => setSyncDpUrl(e.target.value)}
              placeholder="Override DP Image URL (optional)"
              className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-fuchsia-500"
            />
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              disabled={syncingProfile || Boolean(settings?.ig_profile_sync_requested)}
              onClick={() => void handleSyncProfile()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-fuchsia-500/40 bg-fuchsia-500/15 px-4 py-2 text-xs font-bold text-fuchsia-300 hover:bg-fuchsia-500/25 disabled:opacity-60 sm:w-auto"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  syncingProfile || settings?.ig_profile_sync_requested ? 'animate-spin' : ''
                }`}
              />
              {syncingProfile || settings?.ig_profile_sync_requested
                ? 'Syncing IG Profile...'
                : 'Sync From Facebook (Name, Username & DP)'}
            </button>
            <code className="text-[10px] text-slate-500">
              CLI: python worker/ig_session_init.py --sync-from-facebook
            </code>
          </div>
        </div>
      </div>

      {/* 2. Instagram Auto-Reels (ABOVE Facebook Page Auto-Reels) */}
      <form
        onSubmit={handleSaveIg}
        className="space-y-5 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-pink-500/15 text-pink-400 ring-1 ring-pink-500/30">
              <Camera className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Instagram Auto-Reels</h2>
              <p className="text-xs text-slate-400">
                Dedicated 9:16 Image-to-Reels publisher using your{' '}
                <code className="text-slate-300">safe_photos/</code> pipeline.
              </p>
            </div>
          </div>

          <label
            className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
              igEnabled
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-700 bg-[#090d16] text-slate-400'
            }`}
          >
            <input
              type="checkbox"
              checked={igEnabled}
              onChange={(e) => setIgEnabled(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
            {igEnabled ? 'IG Auto-Reels ON' : 'IG Auto-Reels OFF'}
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Instagram Profile URL
            </label>
            <input
              type="url"
              required
              value={igProfileUrl}
              onChange={(e) => setIgProfileUrl(e.target.value)}
              placeholder="https://www.instagram.com/dekhbi.naki/"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-fuchsia-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Image Source (SFW Guard Active)
            </label>
            <select
              value={igSource}
              onChange={(e) =>
                setIgSource(e.target.value as 'safe_photos' | 'website_thumbs')
              }
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-fuchsia-500"
            >
              <option value="safe_photos">Safe Photos Folder (safe_photos/)</option>
              <option value="website_thumbs">Website Safe Thumbnails (SFW Filtered)</option>
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-300">
            <Clock className="h-3.5 w-3.5 text-fuchsia-400" />
            Daily Posting Schedule (BST, comma-separated)
          </label>
          <input
            type="text"
            required
            value={igTimes}
            onChange={(e) => setIgTimes(e.target.value)}
            placeholder="11:30,16:30,21:00,23:45"
            className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-sm text-white outline-none focus:border-fuchsia-500"
          />
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <button
            type="submit"
            disabled={savingIg}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
          >
            <Save className="h-3.5 w-3.5" />
            {savingIg ? 'Saving...' : 'Save Instagram Settings'}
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
            # Auto-Hashtag ({settings?.hashtag_count ?? 5}) {settings?.auto_hashtags_enabled ?? true ? 'ON' : 'OFF'}
          </button>
        </div>
      </form>

      {/* 3. Facebook Page Auto-Reels */}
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
            # Auto-Hashtag ({settings?.hashtag_count ?? 5}) {settings?.auto_hashtags_enabled ?? true ? 'ON' : 'OFF'}
          </button>
        </div>
      </form>

      {/* 4. Safe Photos Folder */}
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

      {/* 5. Collect Photos from Facebook Page */}
      <div className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
              <ImagePlus className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Collect Photos from Social Media</h3>
              <p className="text-xs text-slate-400">
                Collects unique photos from configured Facebook Pages &amp; Instagram Profiles and sends them to <strong>Gemini AI</strong> to clean &amp; generate 2 versions (<code className="text-slate-300">ভার্সন 1</code> &amp; <code className="text-slate-300">ভার্সন 2</code>) directly into <strong>Safe Photos Folder</strong>.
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
            placeholder="Paste Facebook Page/Profile or Instagram Profile/Reels URL"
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
            disabled={!socialMasterEnabled || savedSources.length === 0 || scraping || Boolean(settings?.fb_photo_scrape_url?.trim())}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:py-2"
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

      {/* 6. Unified Reels Queue & Published History (Facebook + Instagram) */}
      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-blue-400" />
            <h3 className="text-sm font-bold text-white">
              Reels Queue &amp; Published History ({unifiedHistory.length})
            </h3>
          </div>
          <button
            type="button"
            disabled={syncingHistory || Boolean(settings?.reels_history_sync_requested)}
            onClick={async () => {
              setSyncingHistory(true);
              try {
                await onSyncReelsHistory();
              } finally {
                setSyncingHistory(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#090d16] px-3 py-1.5 text-xs font-bold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                syncingHistory || settings?.reels_history_sync_requested
                  ? 'animate-spin text-emerald-400'
                  : ''
              }`}
            />
            {syncingHistory || settings?.reels_history_sync_requested ? 'Syncing...' : 'Sync'}
          </button>
        </div>

        {/* Mobile Stacked Cards */}
        <div className="divide-y divide-slate-800/60 md:hidden">
          {unifiedHistory.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              No Reels published yet. Click <strong>Post Now (Next Photo)</strong> above to create &amp; publish your first Reel.
            </div>
          ) : (
            unifiedHistory.map((row) => {
              const thumbUrl = !brokenThumbs[row.source_key]
                ? resolveHistoryThumbnail(row.image_url, row.source_key, safePhotos)
                : null;
              const fbBadge = renderStatusBadge(row.fb?.status, row.fb?.error_message);
              const igBadge = renderStatusBadge(row.ig?.status, row.ig?.error_message);
              const isDeleting = isRowDeleting(row);
              const isConfirming = confirmDeleteKey === row.source_key;

              return (
                <div key={row.source_key} className="flex items-start gap-3 p-4">
                  <div className="flex h-16 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-[#090d16]">
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={row.hook_text || 'Reel source'}
                        loading="lazy"
                        onError={() =>
                          setBrokenThumbs((prev) => ({ ...prev, [row.source_key]: true }))
                        }
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Film className="h-4 w-4 text-slate-500" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="line-clamp-2 text-xs font-medium text-slate-100">
                      {row.hook_text || 'Untitled Reel'}
                    </p>

                    {row.first_comment_url && (
                      <div className="truncate font-mono text-[11px] text-emerald-400">
                        {row.first_comment_url}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-[10px]">
                      <div className="inline-flex items-center gap-1">
                        <span className="font-semibold text-blue-300">FB:</span>
                        <span className={`rounded-full border px-2 py-0.5 font-bold ${fbBadge.classes}`}>
                          {fbBadge.label}
                        </span>
                        {row.fb?.fb_reel_url && (
                          <a
                            href={row.fb.fb_reel_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-blue-400 hover:underline"
                          >
                            View <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>

                      <div className="inline-flex items-center gap-1">
                        <span className="font-semibold text-fuchsia-300">IG:</span>
                        {!row.ig || row.ig.status?.toLowerCase() === 'failed' ? (
                          <button
                            type="button"
                            disabled={
                              !socialMasterEnabled ||
                              postingTarget !== null ||
                              (manualTrigger === 'instagram' && manualSourceKey === row.source_key)
                            }
                            onClick={() => void handleManualPost('instagram', row.source_key)}
                            title={row.ig?.error_message || 'Click to publish this reel to Instagram'}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-bold transition disabled:opacity-60 ${
                              row.ig?.status?.toLowerCase() === 'failed'
                                ? 'border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                                : 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300 hover:bg-fuchsia-500/20'
                            }`}
                          >
                            {(postingTarget === 'instagram' && postingSourceKey === row.source_key) ||
                            (manualTrigger === 'instagram' && manualSourceKey === row.source_key)
                              ? 'POSTING IG...'
                              : row.ig?.status?.toLowerCase() === 'failed'
                              ? 'FAILED (Retry IG)'
                              : 'NOT POSTED'}
                          </button>
                        ) : (
                          <span className={`rounded-full border px-2 py-0.5 font-bold ${igBadge.classes}`}>
                            {igBadge.label}
                          </span>
                        )}
                        {(row.ig?.reel_url || row.ig?.ig_reel_url) && (
                          <a
                            href={row.ig?.reel_url || row.ig?.ig_reel_url || '#'}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-fuchsia-400 hover:underline"
                          >
                            View <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="font-mono text-[10px] text-slate-500">
                        {new Date(row.created_at).toLocaleString()}
                      </span>
                      {isDeleting ? (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-amber-300">
                          <RefreshCw className="h-3 w-3 animate-spin" />
                          DELETING...
                        </span>
                      ) : isConfirming ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleConfirmDeleteRow(row)}
                            className="rounded-lg border border-rose-500/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/30"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteKey(null)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(row.source_key)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-500/20"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800/80 bg-[#0b1120] text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-4 py-3">Photo</th>
                <th className="px-4 py-3">Hook Text</th>
                <th className="px-4 py-3">First Comment Link</th>
                <th className="px-4 py-3">Facebook</th>
                <th className="px-4 py-3">Instagram</th>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3 text-right">Delete</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {unifiedHistory.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No Reels published yet. Click <strong>Post Now (Next Photo)</strong> above to create &amp; publish your first Reel.
                  </td>
                </tr>
              ) : (
                unifiedHistory.map((row) => {
                  const thumbUrl = !brokenThumbs[row.source_key]
                    ? resolveHistoryThumbnail(row.image_url, row.source_key, safePhotos)
                    : null;
                  const fbBadge = renderStatusBadge(row.fb?.status);
                  const igBadge = renderStatusBadge(row.ig?.status);
                  const isDeleting = isRowDeleting(row);
                  const isConfirming = confirmDeleteKey === row.source_key;

                  return (
                    <tr key={row.source_key} className="hover:bg-slate-800/25">
                      <td className="px-4 py-2.5">
                        <div className="flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-[#090d16]">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={row.hook_text || 'Reel source'}
                              loading="lazy"
                              onError={() =>
                                setBrokenThumbs((prev) => ({ ...prev, [row.source_key]: true }))
                              }
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <Film className="h-4 w-4 text-slate-500" />
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-200">{row.hook_text}</td>
                      <td className="max-w-[180px] truncate px-4 py-3 font-mono text-[11px] text-emerald-400">
                        {row.first_comment_url}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${fbBadge.classes}`}
                          >
                            {fbBadge.label}
                          </span>
                          {row.fb?.fb_reel_url && (
                            <a
                              href={row.fb.fb_reel_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:underline"
                            >
                              View <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          {!row.ig || row.ig.status?.toLowerCase() === 'failed' ? (
                            <button
                              type="button"
                              disabled={
                                !socialMasterEnabled ||
                                postingTarget !== null ||
                                (manualTrigger === 'instagram' && manualSourceKey === row.source_key)
                              }
                              onClick={() => void handleManualPost('instagram', row.source_key)}
                              title={row.ig?.error_message || 'Click to publish this reel to Instagram'}
                              className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase transition disabled:opacity-60 ${
                                row.ig?.status?.toLowerCase() === 'failed'
                                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                                  : 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300 hover:bg-fuchsia-500/20'
                              }`}
                            >
                              {(postingTarget === 'instagram' && postingSourceKey === row.source_key) ||
                              (manualTrigger === 'instagram' && manualSourceKey === row.source_key)
                                ? 'POSTING IG...'
                                : row.ig?.status?.toLowerCase() === 'failed'
                                ? 'FAILED (Retry IG)'
                                : 'NOT POSTED'}
                            </button>
                          ) : (
                            <span
                              className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${igBadge.classes}`}
                            >
                              {igBadge.label}
                            </span>
                          )}
                          {(row.ig?.reel_url || row.ig?.ig_reel_url) && (
                            <a
                              href={row.ig?.reel_url || row.ig?.ig_reel_url || '#'}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] text-fuchsia-400 hover:underline"
                            >
                              View <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-400">
                        {new Date(row.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {isDeleting ? (
                          <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-amber-300">
                            <RefreshCw className="h-3 w-3 animate-spin" />
                            DELETING...
                          </span>
                        ) : isConfirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleConfirmDeleteRow(row)}
                              className="rounded-lg border border-rose-500/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/30"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteKey(null)}
                              className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteKey(row.source_key)}
                            title="Delete from dashboard and live Facebook/Instagram"
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-500/20"
                          >
                            <Trash2 className="h-3 w-3" />
                            Delete
                          </button>
                        )}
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
