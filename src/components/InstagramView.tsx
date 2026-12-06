import { useState, type FormEvent } from 'react';
import {
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  Film,
  KeyRound,
  RefreshCw,
  Save,
  Send,
  Trash2,
} from 'lucide-react';
import type {
  AutomationSettings,
  IgReelHistoryItem,
  SafePhotoSyncItem,
} from '../types/automation';

interface InstagramViewProps {
  settings: AutomationSettings | null;
  history: IgReelHistoryItem[];
  safePhotos: SafePhotoSyncItem[];
  onSaveIgSettings: (patch: Partial<AutomationSettings>) => Promise<void>;
  onSyncFromFacebook: (overrides: {
    ig_sync_name: string;
    ig_sync_username: string;
    ig_sync_dp_url: string;
  }) => Promise<void>;
  onManualPostReel: () => Promise<void>;
  onDeleteReelHistory: (id: string) => Promise<void>;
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

export function InstagramView({
  settings,
  history,
  safePhotos,
  onSaveIgSettings,
  onSyncFromFacebook,
  onManualPostReel,
  onDeleteReelHistory,
}: InstagramViewProps) {
  const [enabled, setEnabled] = useState(settings?.ig_reels_enabled ?? false);
  const [times, setTimes] = useState(
    settings?.ig_reels_times || '11:30,16:30,21:00,23:45'
  );
  const [source, setSource] = useState<'safe_photos' | 'website_thumbs'>(
    settings?.ig_reels_source === 'website_thumbs' ? 'website_thumbs' : 'safe_photos'
  );
  const [profileUrl, setProfileUrl] = useState(
    settings?.ig_profile_url || 'https://www.instagram.com/'
  );
  const [sessionVerified, setSessionVerified] = useState(
    settings?.ig_session_verified ?? false
  );
  const [syncName, setSyncName] = useState(settings?.ig_sync_name || '');
  const [syncUsername, setSyncUsername] = useState(settings?.ig_sync_username || '');
  const [syncDpUrl, setSyncDpUrl] = useState(settings?.ig_sync_dp_url || '');
  const [syncingProfile, setSyncingProfile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [postingNow, setPostingNow] = useState(false);
  const [deletingHistoryId, setDeletingHistoryId] = useState<string | null>(null);
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});

  const isManualPending =
    settings?.manual_reel_trigger === 'instagram' ||
    settings?.manual_reel_trigger === 'both';

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveIgSettings({
        ig_reels_enabled: enabled,
        ig_reels_times: times.trim() || '11:30,16:30,21:00,23:45',
        ig_reels_source: source,
        ig_profile_url: profileUrl.trim() || 'https://www.instagram.com/',
        ig_session_verified: sessionVerified,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleManualPost = async () => {
    setPostingNow(true);
    try {
      await onManualPostReel();
    } finally {
      setPostingNow(false);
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

  const handleDeleteHistory = async (id: string) => {
    setDeletingHistoryId(id);
    try {
      await onDeleteReelHistory(id);
    } finally {
      setDeletingHistoryId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Persistent Browser Login Session Card */}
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
              sessionVerified
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {sessionVerified ? 'Session Ready' : 'Login Setup Needed'}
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
                checked={sessionVerified}
                onChange={(e) => setSessionVerified(e.target.checked)}
                className="h-3.5 w-3.5 accent-fuchsia-500"
              />
              Mark Session Verified
            </label>
          </div>
        </div>

        {/* Sync From Facebook (Name, Username & DP) */}
        <div className="space-y-3 rounded-xl border border-slate-800 bg-[#090d16] p-3.5">
          <div>
            <div className="text-xs font-bold text-white">
              Sync Profile From Facebook Page (Name, Username &amp; DP)
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Leaves fields blank to auto-detect from{' '}
              <code className="text-slate-300">
                {settings?.fb_page_url || 'https://www.facebook.com/dekhbinaki'}
              </code>
              , or enter overrides below.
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

      {/* Instagram Auto-Reels Config + Instant Manual Post */}
      <form
        onSubmit={handleSave}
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
            {enabled ? 'IG Auto-Reels ON' : 'IG Auto-Reels OFF'}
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
              value={profileUrl}
              onChange={(e) => setProfileUrl(e.target.value)}
              placeholder="https://www.instagram.com/yourhandle/"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-fuchsia-500"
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
            value={times}
            onChange={(e) => setTimes(e.target.value)}
            placeholder="11:30,16:30,21:00,23:45"
            className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-sm text-white outline-none focus:border-fuchsia-500"
          />
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Instagram Settings'}
          </button>

          <button
            type="button"
            disabled={postingNow || isManualPending}
            onClick={() => void handleManualPost()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-fuchsia-500/40 bg-fuchsia-500/15 px-4 py-2.5 text-xs font-bold text-fuchsia-300 hover:bg-fuchsia-500/25 disabled:opacity-60 sm:w-auto sm:py-2"
          >
            {postingNow || isManualPending ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            {postingNow || isManualPending ? 'Posting Next Reel...' : 'Post Now (Next Photo)'}
          </button>

          <button
            type="button"
            onClick={() =>
              void onSaveIgSettings({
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

      {/* Instagram Reels Queue & Published History */}
      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-fuchsia-400" />
            <h3 className="text-sm font-bold text-white">
              Instagram Reels History ({history.length})
            </h3>
          </div>
        </div>

        {/* Mobile Stacked Cards */}
        <div className="divide-y divide-slate-800/60 md:hidden">
          {history.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              No Instagram Reels published yet. Log in with{' '}
              <code className="text-slate-300">python worker/ig_session_init.py --login</code>{' '}
              and click <strong>Post Now</strong>.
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
                        {item.ig_reel_url && (
                          <a
                            href={item.ig_reel_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-semibold text-fuchsia-400 hover:underline"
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

        {/* Desktop Table */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800/80 bg-[#0b1120] text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-4 py-3">Photo</th>
                <th className="px-4 py-3">Hook Text</th>
                <th className="px-4 py-3">Bridge Link</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3 text-right">Reel</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {history.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No Instagram Reels published yet. Run{' '}
                    <code className="text-slate-300">python worker/ig_session_init.py --login</code>{' '}
                    and click <strong>Post Now</strong>.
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
                          {item.ig_reel_url ? (
                            <a
                              href={item.ig_reel_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-fuchsia-400 hover:underline"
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
