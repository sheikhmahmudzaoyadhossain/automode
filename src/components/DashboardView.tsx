import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Link2,
  Pencil,
  Plus,
  Save,
  Send,
  Settings,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  AutomationQueueItem,
  AutomationSettings,
  AutomationSource,
} from '../types/automation';
import { StageToggle } from './StageToggle';

interface DashboardViewProps {
  mode: 'scraper' | 'uploader';
  sources: AutomationSource[];
  queue: AutomationQueueItem[];
  settings: AutomationSettings | null;
  busyItemId: string | null;
  onAddSource: (name: string, url: string) => Promise<void>;
  onDeleteSource: (id: string) => Promise<void>;
  onToggleSourceScan: (source: AutomationSource) => Promise<void>;
  onManualUpload: (queueId: string) => Promise<void>;
  onManualTelegram: (queueId: string) => Promise<void>;
  onUpdateQueueItem: (
    queueId: string,
    payload: { title: string; thumbnailUrl: string; r2Key?: string | null }
  ) => Promise<void>;
  onDeleteQueueItem: (queueId: string) => Promise<void>;
  onRunStage: (stage: 'scrape' | 'upload' | 'telegram') => Promise<void>;
  onToggleStageAuto: (field: 'auto_scrape' | 'auto_upload') => Promise<void>;
  onOpenSettings: () => void;
}

function getOverallStatus(
  item: AutomationQueueItem,
  settings: AutomationSettings | null
): {
  label: string;
  classes: string;
} {
  if (item.upload_status === 'failed' || item.telegram_status === 'failed') {
    return {
      label: 'FAILED',
      classes: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
    };
  }
  if (item.upload_status === 'uploaded' && item.telegram_status === 'posted') {
    return {
      label: 'PUBLISHED',
      classes: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (item.upload_status === 'uploaded') {
    if (item.link_status !== 'ready' || settings?.auto_telegram === false) {
      return {
        label: 'WAITING APPROVAL',
        classes: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
      };
    }
    return {
      label: 'PROCESSING',
      classes: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
    };
  }
  if (settings?.auto_upload === false) {
    return {
      label: 'WAITING APPROVAL',
      classes: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    };
  }
  return {
    label: 'QUEUED',
    classes: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  };
}

function getHostLabel(urlStr: string | undefined): string {
  if (!urlStr) return 'dekhbi-naki.pages.dev';
  try {
    return new URL(urlStr).host;
  } catch {
    return urlStr;
  }
}

function getSourceHost(urlStr?: string | null): string {
  if (!urlStr) return '';
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function isTelegramQueueItem(item: AutomationQueueItem): boolean {
  const cat = (item.category || '').trim().toLowerCase();
  const url = (item.source_post_url || '').trim().toLowerCase();
  return cat === 'telegram' || url.startsWith('https://t.me/inbox/') || url.includes('t.me/');
}

function isDefaultTitleItem(item: AutomationQueueItem): boolean {
  const t = (item.title || '').trim().toLowerCase();
  return t === 'dn official' || t === 'dn - official' || t === 'untitled' || t === '';
}

function matchesSourceWebsite(item: AutomationQueueItem, source: AutomationSource): boolean {
  if (item.source_id && item.source_id === source.id) return true;
  const itemHost = getSourceHost(item.source_post_url);
  const srcHost = getSourceHost(source.url);
  return Boolean(itemHost && srcHost && itemHost === srcHost);
}

export function DashboardView({
  mode,
  sources,
  queue,
  settings,
  busyItemId,
  onAddSource,
  onDeleteSource,
  onToggleSourceScan,
  onManualUpload,
  onManualTelegram,
  onUpdateQueueItem,
  onDeleteQueueItem,
  onRunStage,
  onToggleStageAuto,
  onOpenSettings,
}: DashboardViewProps) {
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [pageSize, setPageSize] = useState<'10' | '20' | '50' | '100' | 'all'>('20');
  const [currentPage, setCurrentPage] = useState(1);
  const [queueFilter, setQueueFilter] = useState<string>('all');
  const [editingItem, setEditingItem] = useState<AutomationQueueItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editThumbUrl, setEditThumbUrl] = useState('');
  const [editR2Key, setEditR2Key] = useState<string | null | undefined>(undefined);
  const [uploadingThumb, setUploadingThumb] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  const extraHosts = useMemo(() => {
    const knownHosts = new Set(sources.map((s) => getSourceHost(s.url)).filter(Boolean));
    const extras = new Set<string>();
    for (const item of queue) {
      if (isTelegramQueueItem(item)) continue;
      if (item.source_id && sources.some((s) => s.id === item.source_id)) continue;
      const h = getSourceHost(item.source_post_url);
      if (h && !knownHosts.has(h)) extras.add(h);
    }
    return Array.from(extras).sort();
  }, [queue, sources]);

  const filterCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: queue.length,
      telegram_bot: 0,
      default_title: 0,
    };
    for (const src of sources) counts[`source:${src.id}`] = 0;
    for (const host of extraHosts) counts[`host:${host}`] = 0;

    for (const item of queue) {
      if (isTelegramQueueItem(item)) counts.telegram_bot++;
      if (isDefaultTitleItem(item)) counts.default_title++;
      let matchedSrc = false;
      for (const src of sources) {
        if (matchesSourceWebsite(item, src)) {
          counts[`source:${src.id}`]++;
          matchedSrc = true;
          break;
        }
      }
      if (!matchedSrc && !isTelegramQueueItem(item)) {
        const h = getSourceHost(item.source_post_url);
        if (h && `host:${h}` in counts) counts[`host:${h}`]++;
      }
    }
    return counts;
  }, [queue, sources, extraHosts]);

  const filteredQueue = useMemo(() => {
    if (queueFilter === 'all') return queue;
    if (queueFilter === 'telegram_bot') {
      return queue.filter(isTelegramQueueItem);
    }
    if (queueFilter === 'default_title') {
      return queue.filter(isDefaultTitleItem);
    }
    if (queueFilter.startsWith('source:')) {
      const srcId = queueFilter.slice('source:'.length);
      const src = sources.find((s) => s.id === srcId);
      return src ? queue.filter((item) => matchesSourceWebsite(item, src)) : queue;
    }
    if (queueFilter.startsWith('host:')) {
      const host = queueFilter.slice('host:'.length);
      return queue.filter((item) => !isTelegramQueueItem(item) && getSourceHost(item.source_post_url) === host);
    }
    return queue;
  }, [queue, queueFilter, sources]);

  const numericPageSize =
    pageSize === 'all' ? Math.max(filteredQueue.length, 1) : Number(pageSize);
  const totalPages =
    pageSize === 'all' ? 1 : Math.max(1, Math.ceil(filteredQueue.length / numericPageSize));

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const visibleQueue = useMemo(() => {
    if (pageSize === 'all') return filteredQueue;
    const start = (currentPage - 1) * numericPageSize;
    return filteredQueue.slice(start, start + numericPageSize);
  }, [filteredQueue, pageSize, currentPage, numericPageSize]);

  const uploadedCount = queue.filter((q) => q.upload_status === 'uploaded').length;
  const postedCount = queue.filter((q) => q.telegram_status === 'posted').length;
  const pendingUploadCount = queue.filter((q) => q.upload_status === 'pending').length;

  const handleSubmitSource = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newUrl.trim()) return;
    setAdding(true);
    try {
      await onAddSource(newName.trim(), newUrl.trim());
      setNewName('');
      setNewUrl('');
      setShowAddModal(false);
    } finally {
      setAdding(false);
    }
  };

  const openEditModal = (item: AutomationQueueItem) => {
    setEditingItem(item);
    setEditTitle(item.title || '');
    setEditThumbUrl(item.thumbnail_url || '');
    setEditR2Key(undefined);
    setEditError('');
  };

  const handleThumbFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editingItem) return;
    setUploadingThumb(true);
    setEditError('');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected image file.'));
        reader.readAsDataURL(file);
      });
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch('/api/r2-upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          dataUrl,
          folder: 'thumbnails',
          oldUrl: editingItem.thumbnail_url,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        publicUrl?: string;
        r2Key?: string;
        error?: string;
      };
      if (!res.ok || !json.publicUrl) {
        throw new Error(json.error || `Upload failed (${res.status})`);
      }
      setEditThumbUrl(json.publicUrl);
      setEditR2Key(json.r2Key ?? null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingThumb(false);
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingItem || !editTitle.trim() || !editThumbUrl.trim()) return;
    setSavingEdit(true);
    setEditError('');
    try {
      await onUpdateQueueItem(editingItem.id, {
        title: editTitle.trim(),
        thumbnailUrl: editThumbUrl.trim(),
        r2Key: editR2Key,
      });
      setEditingItem(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="space-y-6">
      {mode === 'scraper' ? (
        /* Scrape Website Section (ONLY source websites) */
        <section className="rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-5">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
              <h2 className="text-sm font-bold text-white">Scrape Website</h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                {settings?.skip_duplicates !== false ? 'Skip Duplicates' : 'Duplicates Allowed'}
              </span>
              <StageToggle
                label="Scraper"
                isAuto={settings?.auto_scrape ?? true}
                onToggle={() => onToggleStageAuto('auto_scrape')}
              />
            </div>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <button
                type="button"
                onClick={() => onRunStage('scrape')}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-300 transition hover:bg-sky-500/25 sm:flex-none sm:py-1.5"
              >
                <Globe className="h-3.5 w-3.5" />
                Scan Now
              </button>
              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-800 px-3 py-2 text-xs font-semibold text-white ring-1 ring-slate-700 transition hover:bg-slate-700 sm:flex-none sm:py-1.5"
              >
                <Plus className="h-3.5 w-3.5 text-emerald-400" />
                Add Website
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:flex sm:flex-wrap">
            {sources.length === 0 ? (
              <div className="text-xs text-slate-500">
                No source websites saved yet. Click &ldquo;+ Add Website&rdquo; to add one.
              </div>
            ) : (
              sources.map((src) => (
                <div
                  key={src.id}
                  className="flex items-center justify-between gap-2.5 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2.5 text-xs sm:justify-start sm:py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        src.status === 'error'
                          ? 'bg-rose-400'
                          : src.auto_scan
                          ? 'bg-emerald-400'
                          : 'bg-slate-500'
                      }`}
                    />
                    <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-200">{src.name}</div>
                      <div className="truncate text-[11px] text-slate-500 sm:hidden">
                        {src.url}
                      </div>
                    </div>
                    <span className="hidden max-w-[200px] truncate text-slate-500 sm:inline">
                      {src.url}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onToggleSourceScan(src)}
                      className={`rounded-md px-2 py-1 text-[10px] font-bold sm:px-1.5 sm:py-0.5 ${
                        src.auto_scan
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {src.auto_scan ? 'AUTO' : 'PAUSED'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteSource(src.id)}
                      title="Remove website"
                      className="p-1 text-slate-500 transition hover:text-rose-400 sm:p-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      ) : (
        /* Auto Uploader Header (NO source websites list; clean destination pill + stage toggle) */
        <section className="flex flex-col gap-3 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:p-5">
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <h2 className="text-sm font-bold text-white">Auto Uploader</h2>
            <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
              Target: {getHostLabel(settings?.dest_site_url)}
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-white"
            >
              <Settings className="h-3.5 w-3.5" />
              Configure in Settings
            </button>
            <StageToggle
              label="Auto Uploader"
              isAuto={settings?.auto_upload ?? true}
              onToggle={() => onToggleStageAuto('auto_upload')}
            />
          </div>
          {pendingUploadCount > 0 && (
            <button
              type="button"
              onClick={() => onRunStage('upload')}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-500/15 px-3 py-2 text-xs font-semibold text-violet-300 transition hover:bg-violet-500/25 sm:w-auto sm:py-1.5"
            >
              <UploadCloud className="h-3.5 w-3.5" />
              Upload Pending ({pendingUploadCount})
            </button>
          )}
        </section>
      )}

      {/* 4 Connected Pipeline Status Cards */}
      <section className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <div className="relative rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400">1. Scrape</span>
            <Globe className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{queue.length}</div>
          <div className="mt-1 text-[11px] text-slate-500">
            {sources.filter((s) => s.auto_scan).length} active sources
          </div>
          <ArrowRight className="pointer-events-none absolute top-1/2 -right-2.5 hidden h-4 w-4 -translate-y-1/2 text-slate-600 lg:block" />
        </div>

        <div className="relative rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400">2. Upload</span>
            <UploadCloud className="h-4 w-4 text-violet-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{uploadedCount}</div>
          <div className="mt-1 text-[11px] text-slate-500">
            {pendingUploadCount} queued for upload
          </div>
          <ArrowRight className="pointer-events-none absolute top-1/2 -right-2.5 hidden h-4 w-4 -translate-y-1/2 text-slate-600 lg:block" />
        </div>

        <div className="relative rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400">3. Preview Link</span>
            <Link2 className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{uploadedCount}</div>
          <div className="mt-1 text-[11px] text-slate-500">Live /v/:id OG cards</div>
          <ArrowRight className="pointer-events-none absolute top-1/2 -right-2.5 hidden h-4 w-4 -translate-y-1/2 text-slate-600 lg:block" />
        </div>

        <div className="rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400">4. Telegram Post</span>
            <Send className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{postedCount}</div>
          <div className="mt-1 text-[11px] text-slate-500">
            Target: {settings?.telegram_chat_id || '@dekhbinaki'}
          </div>
        </div>
      </section>

      {/* Video Queue Table (STATIC THUMBNAILS ONLY — NO PLAY OVERLAYS) */}
      <section className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-white">
              Video Queue ({filteredQueue.length}
              {queueFilter !== 'all' ? ` / ${queue.length}` : ''})
            </h2>
            <span className="hidden text-[11px] text-slate-500 sm:inline">Static thumbnails only</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] text-slate-400">Show:</span>
            <select
              aria-label="Video Queue page size"
              value={pageSize}
              onChange={(e) => {
                setPageSize(e.target.value as '10' | '20' | '50' | '100' | 'all');
                setCurrentPage(1);
              }}
              className="rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-1 text-xs font-semibold text-white outline-none focus:border-emerald-500"
            >
              <option value="10">10</option>
              <option value="20">20</option>
              <option value="50">50</option>
              <option value="100">100</option>
              <option value="all">All ({filteredQueue.length})</option>
            </select>
          </div>
        </div>

        {/* Source & Default Title Filter Bar */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 bg-[#0b1120]/60 px-4 py-2.5 sm:px-5">
          {[
            { id: 'all', label: 'All', count: filterCounts.all ?? queue.length },
            ...sources.map((src) => ({
              id: `source:${src.id}`,
              label: src.name,
              count: filterCounts[`source:${src.id}`] ?? 0,
            })),
            ...extraHosts.map((host) => ({
              id: `host:${host}`,
              label: host,
              count: filterCounts[`host:${host}`] ?? 0,
            })),
            { id: 'telegram_bot', label: 'Telegram Bot', count: filterCounts.telegram_bot ?? 0 },
            { id: 'default_title', label: 'Default Title', count: filterCounts.default_title ?? 0 },
          ].map((opt) => {
            const active = queueFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setQueueFilter(opt.id);
                  setCurrentPage(1);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                  active
                    ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-300'
                    : 'border-slate-800 bg-[#090d16] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <span>{opt.label}</span>
                <span className="rounded-full bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-400">
                  {opt.count}
                </span>
              </button>
            );
          })}
          {queueFilter !== 'all' && (
            <button
              type="button"
              onClick={() => {
                setQueueFilter('all');
                setCurrentPage(1);
              }}
              className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
            >
              <X className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>

        {/* Mobile Stacked Cards */}
        <div className="divide-y divide-slate-800/60 md:hidden">
          {visibleQueue.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              Queue is empty. Only brand-new future posts will appear here.
            </div>
          ) : (
            visibleQueue.map((item) => {
              const badge = getOverallStatus(item, settings);
              const busy = busyItemId === item.id;
              const directVid = (item.video_parts || []).find((p) => /\.(mp4|webm|mov)(\/|\?|$)/i.test(p));
              return (
                <div key={item.id} className="space-y-3 p-4">
                  <div className="flex items-start gap-3">
                    {item.thumbnail_url ? (
                      <img
                        src={item.thumbnail_url}
                        alt={item.title}
                        loading="lazy"
                        className="h-14 w-24 shrink-0 rounded-lg border border-slate-800 object-cover"
                      />
                    ) : directVid ? (
                      <video
                        src={`${directVid}#t=1.5`}
                        preload="metadata"
                        muted
                        playsInline
                        className="h-14 w-24 shrink-0 rounded-lg border border-slate-800 bg-slate-950 object-cover"
                      />
                    ) : (
                      <div className="flex h-14 w-24 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-[10px] text-slate-500">
                        No Thumb
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="line-clamp-2 text-xs font-semibold text-slate-100">
                        {item.title}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.classes}`}
                        >
                          {badge.label}
                        </span>
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                            item.telegram_status === 'posted'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : item.telegram_status === 'failed'
                              ? 'bg-rose-500/15 text-rose-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          TG: {item.telegram_status}
                          {item.telegram_message_id ? ` #${item.telegram_message_id}` : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1 rounded-xl border border-slate-800/70 bg-[#090d16] p-2.5 text-[11px]">
                    <a
                      href={item.source_post_url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1 truncate text-slate-400 hover:text-slate-200"
                    >
                      <span className="shrink-0 text-slate-500">Src:</span>
                      <span className="truncate">{item.source_post_url}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                    {item.destination_url ? (
                      <a
                        href={item.destination_url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 truncate font-mono text-emerald-400 hover:underline"
                      >
                        <span className="shrink-0 font-sans text-slate-500">Dest:</span>
                        <span className="truncate">{item.destination_url}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      <div className="text-slate-600">Dest: Not uploaded</div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.upload_status !== 'uploaded' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onManualUpload(item.id)}
                          className="rounded-lg border border-violet-500/30 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-300 hover:bg-violet-500/25 disabled:opacity-50"
                        >
                          Approve / Upload
                        </button>
                      )}
                      {item.upload_status === 'uploaded' &&
                        item.telegram_status !== 'posted' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onManualTelegram(item.id)}
                            className="rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                          >
                            Post TG
                          </button>
                        )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openEditModal(item)}
                        title="Edit title & thumbnail"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-xs text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onDeleteQueueItem(item.id)}
                        title="Delete queue row"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-xs text-slate-400 hover:border-rose-500/30 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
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
                <th className="px-4 py-3">Thumbnail</th>
                <th className="px-4 py-3">Source URL</th>
                <th className="px-4 py-3">Destination URL</th>
                <th className="px-4 py-3">Telegram Status</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {visibleQueue.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    Queue is empty. Only brand-new future posts will appear here.
                  </td>
                </tr>
              ) : (
                visibleQueue.map((item) => {
                  const badge = getOverallStatus(item, settings);
                  const busy = busyItemId === item.id;
                  const directVid = (item.video_parts || []).find((p) => /\.(mp4|webm|mov)(\/|\?|$)/i.test(p));
                  return (
                    <tr key={item.id} className="transition hover:bg-slate-800/25">
                      <td className="px-4 py-3">
                        {item.thumbnail_url ? (
                          <img
                            src={item.thumbnail_url}
                            alt={item.title}
                            loading="lazy"
                            className="h-12 w-20 rounded-lg border border-slate-800 object-cover"
                          />
                        ) : directVid ? (
                          <video
                            src={`${directVid}#t=1.5`}
                            preload="metadata"
                            muted
                            playsInline
                            className="h-12 w-20 rounded-lg border border-slate-800 bg-slate-950 object-cover"
                          />
                        ) : (
                          <div className="flex h-12 w-20 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-[10px] text-slate-500">
                            No Thumb
                          </div>
                        )}
                      </td>
                      <td className="max-w-[220px] px-4 py-3">
                        <div className="truncate font-medium text-slate-200">{item.title}</div>
                        <a
                          href={item.source_post_url}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-[11px] text-slate-500 hover:text-slate-300"
                        >
                          <span className="truncate">{item.source_post_url}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      </td>
                      <td className="max-w-[210px] px-4 py-3">
                        {item.destination_url ? (
                          <a
                            href={item.destination_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex max-w-full items-center gap-1 truncate font-mono text-[11px] text-emerald-400 hover:underline"
                          >
                            <span className="truncate">{item.destination_url}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="text-slate-600">Not uploaded</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                            item.telegram_status === 'posted'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : item.telegram_status === 'failed'
                              ? 'bg-rose-500/15 text-rose-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {item.telegram_status}
                          {item.telegram_message_id ? ` #${item.telegram_message_id}` : ''}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${badge.classes}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {item.upload_status !== 'uploaded' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => onManualUpload(item.id)}
                              className="rounded-lg border border-violet-500/30 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-300 hover:bg-violet-500/25 disabled:opacity-50"
                            >
                              Approve / Upload
                            </button>
                          )}
                          {item.upload_status === 'uploaded' &&
                            item.telegram_status !== 'posted' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => onManualTelegram(item.id)}
                                className="rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                              >
                                Post TG
                              </button>
                            )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openEditModal(item)}
                            title="Edit title & thumbnail"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onDeleteQueueItem(item.id)}
                            title="Delete queue row"
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {pageSize !== 'all' && filteredQueue.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 bg-[#0b1120] px-4 py-3 text-xs sm:px-5">
            <span className="text-slate-400">
              Page <strong className="text-white">{currentPage}</strong> of{' '}
              <strong className="text-white">{totalPages}</strong> • Total{' '}
              <strong className="text-white">{filteredQueue.length}</strong> videos
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-semibold text-white transition hover:bg-slate-700 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-semibold text-white transition hover:bg-slate-700 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Add Website Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-800 bg-[#0f1623] p-5 shadow-2xl sm:p-6">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white">Edit Title &amp; Thumbnail</h3>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Syncs Queue, Dekhbi Naki Website, and Telegram post in-place.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Title
                </label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Thumbnail Preview
                </label>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="h-24 w-40 shrink-0 overflow-hidden rounded-xl border border-slate-800 bg-[#090d16]">
                    {editThumbUrl ? (
                      <img
                        src={editThumbUrl}
                        alt="Thumbnail preview"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-slate-600">
                        <ImageIcon className="h-6 w-6" />
                      </div>
                    )}
                  </div>
                  <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25">
                    <UploadCloud className="h-3.5 w-3.5" />
                    {uploadingThumb ? 'Uploading to R2...' : 'Upload New Image'}
                    <input
                      type="file"
                      accept="image/*"
                      disabled={uploadingThumb || savingEdit}
                      onChange={handleThumbFileChange}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Thumbnail URL
                </label>
                <input
                  type="url"
                  required
                  value={editThumbUrl}
                  onChange={(e) => {
                    setEditThumbUrl(e.target.value);
                    setEditR2Key(undefined);
                  }}
                  placeholder="https://..."
                  className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
                />
              </div>

              {editError && (
                <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {editError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploadingThumb || savingEdit}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingEdit ? 'Syncing...' : 'Save & Sync All'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0f1623] p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Add Source Website</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitSource} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Website Name
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Unic Society"
                  className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Website URL
                </label>
                <input
                  type="url"
                  required
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  placeholder="https://example.com/"
                  className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={adding}
                  className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {adding ? 'Saving...' : 'Save Website'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
