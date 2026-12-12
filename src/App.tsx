import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { callApi, supabase } from './lib/supabase';
import type {
  AutomationLog,
  AutomationQueueItem,
  AutomationSettings,
  AutomationSource,
  FbReelHistoryItem,
  IgReelHistoryItem,
  NavTab,
  ReelDeleteQueueItem,
  SafePhotoSyncItem,
} from './types/automation';
import { LoginScreen } from './components/LoginScreen';
import { MobileBottomNav, Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { LiveTasksPanel } from './components/LiveTasksPanel';
import { DashboardView } from './components/DashboardView';
import { DirectLinksView } from './components/DirectLinksView';
import { TelegramBotView } from './components/TelegramBotView';
import { FacebookView } from './components/FacebookView';
import { LogHistoryView } from './components/LogHistoryView';
import { R2StorageView } from './components/R2StorageView';
import { SettingsView } from './components/SettingsView';

const TAB_HASHES: Record<NavTab, string> = {
  scraper: '#scraper',
  uploader: '#auto-uploader',
  links: '#direct-links',
  telegram: '#telegram-bot',
  facebook: '#social-media',
  history: '#log-history',
  r2: '#r2-storage',
  settings: '#settings',
};

const HASH_TO_TAB: Record<string, NavTab> = {
  '#scraper': 'scraper',
  '#auto-uploader': 'uploader',
  '#direct-links': 'links',
  '#telegram-bot': 'telegram',
  '#social-media': 'facebook',
  '#facebook': 'facebook',
  '#log-history': 'history',
  '#r2-storage': 'r2',
  '#settings': 'settings',
};

function getInitialTab(): NavTab {
  const hash = window.location.hash.toLowerCase();
  if (HASH_TO_TAB[hash]) return HASH_TO_TAB[hash];
  const saved = localStorage.getItem('automode_active_tab') as NavTab | null;
  if (saved && TAB_HASHES[saved]) return saved;
  return 'scraper';
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [activeTab, setActiveTabState] = useState<NavTab>(() => getInitialTab());

  const setActiveTab = useCallback((tab: NavTab) => {
    setActiveTabState(tab);
    localStorage.setItem('automode_active_tab', tab);
    const targetHash = TAB_HASHES[tab];
    if (window.location.hash !== targetHash) {
      window.history.pushState(null, '', targetHash);
    }
  }, []);

  useEffect(() => {
    const syncFromHash = () => {
      const next = HASH_TO_TAB[window.location.hash.toLowerCase()];
      if (next) {
        setActiveTabState(next);
        localStorage.setItem('automode_active_tab', next);
      }
    };
    window.addEventListener('hashchange', syncFromHash);
    window.addEventListener('popstate', syncFromHash);
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      window.removeEventListener('popstate', syncFromHash);
    };
  }, []);
  const [sources, setSources] = useState<AutomationSource[]>([]);
  const [queue, setQueue] = useState<AutomationQueueItem[]>([]);
  const [settings, setSettings] = useState<AutomationSettings | null>(null);
  const [logs, setLogs] = useState<AutomationLog[]>([]);
  const [fbReelsHistory, setFbReelsHistory] = useState<FbReelHistoryItem[]>([]);
  const [igReelsHistory, setIgReelsHistory] = useState<IgReelHistoryItem[]>([]);
  const [reelDeleteQueue, setReelDeleteQueue] = useState<ReelDeleteQueueItem[]>([]);
  const [safePhotos, setSafePhotos] = useState<SafePhotoSyncItem[]>([]);

  const [running, setRunning] = useState(false);
  const [mobileLiveOpen, setMobileLiveOpen] = useState(false);
  const autoUploadCooldownRef = useRef<number>(0);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    message: string;
    variant: 'success' | 'info' | 'error';
  } | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_evt, newSession) => {
      setSession(newSession);
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const name = settings?.site_name?.trim() || 'AutoMode';
    document.title = `${name} — Video Automation Control Panel`;
  }, [settings?.site_name]);

  const showToast = (
    message: string,
    variant: 'success' | 'info' | 'error' = 'success'
  ) => {
    setToast({ message, variant });
    setTimeout(() => setToast(null), 4500);
  };

  const fetchAllQueueItems = useCallback(async (): Promise<AutomationQueueItem[]> => {
    const all: AutomationQueueItem[] = [];
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabase
        .from('automation_queue')
        .select('*')
        .order('created_at', { ascending: false })
        .range(from, from + pageSize - 1);
      if (error || !data || data.length === 0) break;
      all.push(...(data as AutomationQueueItem[]));
      if (data.length < pageSize) break;
    }
    return all;
  }, []);

  const refreshAll = useCallback(async () => {
    if (!session) return;
    const [srcRes, allQueue, setRes, logRes, fbRes, igRes, delRes, safePhotosRes] = await Promise.all([
      supabase.from('automation_sources').select('*').order('created_at', { ascending: true }),
      fetchAllQueueItems(),
      supabase.from('automation_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('automation_logs').select('*').order('created_at', { ascending: false }).limit(60),
      supabase.from('fb_reels_history').select('*').order('created_at', { ascending: false }).limit(50),
      supabase.from('ig_reels_history').select('*').order('created_at', { ascending: false }).limit(50),
      supabase
        .from('reel_delete_queue')
        .select('*')
        .in('status', ['pending', 'processing'])
        .gte('created_at', new Date(Date.now() - 5 * 60 * 1000).toISOString())
        .limit(50),
      supabase.from('safe_photos_sync').select('*').order('filename', { ascending: true }).limit(250),
    ]);
    if (srcRes.data) setSources(srcRes.data as AutomationSource[]);
    setQueue(allQueue);
    if (fbRes.data) setFbReelsHistory(fbRes.data as FbReelHistoryItem[]);
    if (igRes.data) setIgReelsHistory(igRes.data as IgReelHistoryItem[]);
    if (delRes.data) setReelDeleteQueue(delRes.data as ReelDeleteQueueItem[]);
    if (safePhotosRes.data) setSafePhotos(safePhotosRes.data as SafePhotoSyncItem[]);
    if (setRes.data) {
      const loaded = setRes.data as AutomationSettings;
      const storedLocal = localStorage.getItem('automode_last_auto_scan_at');

      if (loaded.last_auto_scan_at) {
        localStorage.setItem('automode_last_auto_scan_at', loaded.last_auto_scan_at);
      } else if (loaded.master_auto_mode) {
        const fallbackTs = storedLocal || new Date().toISOString();
        loaded.last_auto_scan_at = fallbackTs;
        localStorage.setItem('automode_last_auto_scan_at', fallbackTs);
        const { error: initErr } = await supabase
          .from('automation_settings')
          .update({ last_auto_scan_at: fallbackTs })
          .eq('id', loaded.id);
        if (initErr) {
          console.error('Failed to persist last_auto_scan_at:', initErr.message);
        }
      }
      setSettings(loaded);
    }
    if (logRes.data) setLogs(logRes.data as AutomationLog[]);
  }, [session, fetchAllQueueItems]);

  useEffect(() => {
    if (!session) return;
    void refreshAll();
    const timer = setInterval(() => {
      void refreshAll();
    }, 8000);
    return () => clearInterval(timer);
  }, [session, refreshAll]);

  // Auto-Uploader watcher: only trigger from browser if VPS daemon is offline (no recent heartbeat)
  useEffect(() => {
    if (!session || !settings?.auto_upload || running) return;
    const hbMs = settings.worker_heartbeat_at ? new Date(settings.worker_heartbeat_at).getTime() : 0;
    if (hbMs && !Number.isNaN(hbMs) && Date.now() - hbMs < 90_000) return;
    const hasQueued = queue.some((q) => q.upload_status === 'pending');
    if (!hasQueued) return;
    const now = Date.now();
    if (now - autoUploadCooldownRef.current < 15_000) return;
    autoUploadCooldownRef.current = now;
    void handleRunStage('upload', settings);
  }, [session, settings, queue, running]);

  const handleToggleAutoMode = async () => {
    if (!settings) return;
    const next = !settings.master_auto_mode;
    const patch: Partial<AutomationSettings> = {
      master_auto_mode: next,
      updated_at: new Date().toISOString(),
    };
    if (next && !settings.last_auto_scan_at) {
      const fallbackTs =
        localStorage.getItem('automode_last_auto_scan_at') || new Date().toISOString();
      patch.last_auto_scan_at = fallbackTs;
      localStorage.setItem('automode_last_auto_scan_at', fallbackTs);
    }
    const { error } = await supabase
      .from('automation_settings')
      .update(patch)
      .eq('id', settings.id);
    if (error) {
      showToast(error.message);
      return;
    }
    setSettings({ ...settings, ...patch });
    showToast(`Auto Mode turned ${next ? 'ON' : 'OFF'}`);
  };

  const handleToggleStageAuto = async (
    field: 'auto_scrape' | 'auto_upload' | 'auto_link' | 'auto_telegram'
  ) => {
    if (!settings) return;
    const next = !settings[field];
    const { error } = await supabase
      .from('automation_settings')
      .update({ [field]: next, updated_at: new Date().toISOString() })
      .eq('id', 1);
    if (error) {
      showToast(error.message, 'error');
      return;
    }
    const nextSettings: AutomationSettings = { ...settings, [field]: next };
    setSettings(nextSettings);
    showToast(
      `${field.replace('auto_', '').toUpperCase()} set to ${next ? 'AUTO' : 'MANUAL'}`,
      'info'
    );

    if (next) {
      if (field === 'auto_upload' && queue.some((q) => q.upload_status === 'pending')) {
        void handleRunStage('upload', nextSettings);
      } else if (
        field === 'auto_link' &&
        queue.some((q) => q.upload_status === 'uploaded' && q.link_status === 'pending')
      ) {
        void handleRunStage('link', nextSettings);
      } else if (
        field === 'auto_telegram' &&
        queue.some(
          (q) =>
            q.upload_status === 'uploaded' &&
            q.link_status === 'ready' &&
            q.telegram_status === 'pending'
        )
      ) {
        void handleRunStage('telegram', nextSettings);
      }
    }
  };

  const handleRunStage = async (
    stage: 'all' | 'scrape' | 'upload' | 'link' | 'telegram',
    overrideSettings?: AutomationSettings
  ) => {
    const activeSettings = overrideSettings ?? settings;
    setRunning(true);
    try {
      type PipelineSummary = {
        scraped: number;
        inserted: number;
        skipped: number;
        uploaded: number;
        linksApproved: number;
        posted: number;
        remaining_scrape_estimate?: number;
        remaining_upload_pending?: number;
        remaining_telegram_pending?: number;
        has_more_scrape?: boolean;
        has_more_uploads?: boolean;
        has_more_telegram?: boolean;
      };

      const res = await callApi<{ ok: boolean; summary?: PipelineSummary }>(
        '/api/run-pipeline',
        { stage }
      );
      await refreshAll();

      let totalInserted = res.summary?.inserted ?? 0;
      let totalUploaded = res.summary?.uploaded ?? 0;
      let totalPosted = res.summary?.posted ?? 0;

      let hasMoreScrape = Boolean(res.summary?.has_more_scrape);
      let hasMoreUploads = Boolean(res.summary?.has_more_uploads);
      let hasMoreTelegram = Boolean(res.summary?.has_more_telegram);

      let guard = 0;
      while (hasMoreScrape && (stage === 'scrape' || stage === 'all') && guard < 50) {
        guard++;
        const nextScrape = await callApi<{ ok: boolean; summary?: PipelineSummary }>(
          '/api/run-pipeline',
          { stage: 'scrape' }
        );
        await refreshAll();
        totalInserted += nextScrape.summary?.inserted ?? 0;
        totalUploaded += nextScrape.summary?.uploaded ?? 0;
        totalPosted += nextScrape.summary?.posted ?? 0;
        hasMoreScrape = Boolean(nextScrape.summary?.has_more_scrape);
        if (nextScrape.summary?.has_more_uploads) hasMoreUploads = true;
        if (nextScrape.summary?.has_more_telegram) hasMoreTelegram = true;
      }

      if (stage === 'scrape' || stage === 'all') {
        if (totalInserted === 0) {
          showToast('Scan complete — 0 new content found (all up to date)', 'info');
        } else {
          showToast(
            `Scan complete — ${totalInserted} new content${totalInserted === 1 ? '' : 's'} found & queued!`,
            'success'
          );
        }
      }

      const shouldContinueUploads =
        activeSettings?.auto_upload || stage === 'upload';
      const shouldContinueTelegram =
        activeSettings?.auto_telegram || stage === 'telegram';

      if ((stage === 'scrape' || stage === 'all') && activeSettings?.auto_upload) {
        if ((res.summary?.remaining_upload_pending ?? 0) > 0 || totalInserted > 0) {
          hasMoreUploads = true;
        }
      }
      if ((stage === 'scrape' || stage === 'all' || stage === 'upload') && activeSettings?.auto_telegram) {
        if ((res.summary?.remaining_telegram_pending ?? 0) > 0 || totalUploaded > 0) {
          hasMoreTelegram = true;
        }
      }

      guard = 0;
      while (hasMoreUploads && shouldContinueUploads && guard < 40) {
        guard++;
        const nextRes = await callApi<{ ok: boolean; summary?: PipelineSummary }>(
          '/api/run-pipeline',
          { stage: 'upload' }
        );
        await refreshAll();
        totalUploaded += nextRes.summary?.uploaded ?? 0;
        hasMoreUploads = Boolean(nextRes.summary?.has_more_uploads);
        if (nextRes.summary?.has_more_telegram) {
          hasMoreTelegram = true;
        }
      }

      guard = 0;
      while (hasMoreTelegram && shouldContinueTelegram && guard < 80) {
        guard++;
        const nextRes = await callApi<{ ok: boolean; summary?: PipelineSummary }>(
          '/api/run-pipeline',
          { stage: 'telegram' }
        );
        await refreshAll();
        totalPosted += nextRes.summary?.posted ?? 0;
        hasMoreTelegram = Boolean(nextRes.summary?.has_more_telegram);
      }

      if (stage !== 'scrape' && stage !== 'all') {
        showToast(
          `Pipeline (${stage}) finished — ${totalUploaded} uploaded, ${totalPosted} posted.`,
          'success'
        );
      } else if (totalUploaded > 0 || totalPosted > 0) {
        showToast(
          `Auto-pipeline complete — ${totalUploaded} uploaded, ${totalPosted} posted to Telegram.`,
          'success'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (stage === 'scrape' || stage === 'all') {
        const finishedAt = new Date().toISOString();
        localStorage.setItem('automode_last_auto_scan_at', finishedAt);
        setSettings((prev) => (prev ? { ...prev, last_auto_scan_at: finishedAt } : prev));
        try {
          const { error: scanTsErr } = await supabase
            .from('automation_settings')
            .update({ last_auto_scan_at: finishedAt })
            .eq('id', activeSettings?.id ?? 1);
          if (scanTsErr) {
            console.error('Failed to update last_auto_scan_at:', scanTsErr.message);
          }
        } catch (tsErr) {
          console.error('Failed to persist last_auto_scan_at:', tsErr);
        }
      }
      setRunning(false);
    }
  };

  const handleAddSource = async (name: string, url: string) => {
    const { error } = await supabase.from('automation_sources').insert({
      name,
      url,
      source_type: 'auto',
      auto_scan: true,
      scan_interval_minutes: settings?.scan_interval_minutes ?? 30,
      status: 'active',
    });
    if (error) {
      showToast(error.message);
      return;
    }
    await refreshAll();
    showToast(`Added source: ${name}`);
  };

  const handleDeleteSource = async (id: string) => {
    const { error } = await supabase.from('automation_sources').delete().eq('id', id);
    if (error) showToast(error.message);
    else await refreshAll();
  };

  const handleToggleSourceScan = async (src: AutomationSource) => {
    const { error } = await supabase
      .from('automation_sources')
      .update({ auto_scan: !src.auto_scan, status: !src.auto_scan ? 'active' : 'paused' })
      .eq('id', src.id);
    if (error) showToast(error.message);
    else await refreshAll();
  };

  const handleManualUpload = async (queueId: string) => {
    setBusyItemId(queueId);
    try {
      await callApi('/api/upload-item', { queueId });
      await refreshAll();
      showToast('Video uploaded to destination!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyItemId(null);
    }
  };

  const handleApproveLink = async (queueId: string) => {
    const { error } = await supabase
      .from('automation_queue')
      .update({ link_status: 'ready', updated_at: new Date().toISOString() })
      .eq('id', queueId);
    if (error) showToast(error.message);
    else {
      await refreshAll();
      showToast('Direct link approved for sharing & Telegram.');
    }
  };

  const handleManualTelegram = async (queueId: string) => {
    setBusyItemId(queueId);
    try {
      await callApi('/api/post-telegram', { queueId });
      await refreshAll();
      showToast('Posted to Telegram!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyItemId(null);
    }
  };

  const handleUpdateQueueItem = async (
    queueId: string,
    payload: { title: string; thumbnailUrl: string; r2Key?: string | null }
  ) => {
    setBusyItemId(queueId);
    try {
      const res = await callApi<{
        ok: boolean;
        sync?: {
          queue: boolean;
          website: boolean;
          telegram: boolean;
          websiteError?: string | null;
          telegramError?: string | null;
        };
      }>('/api/update-queue-item', { queueId, ...payload });
      await refreshAll();
      const parts = ['Queue'];
      if (res.sync?.website) parts.push('Website');
      if (res.sync?.telegram) parts.push('Telegram');
      const warn = res.sync?.telegramError || res.sync?.websiteError;
      showToast(
        warn
          ? `Updated ${parts.join(' & ')} (note: ${warn})`
          : `Updated & synced: ${parts.join(', ')}`,
        warn ? 'info' : 'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleDeleteQueueItem = async (queueId: string) => {
    setBusyItemId(queueId);
    try {
      const res = await callApi<{
        ok: boolean;
        websiteDeleted?: boolean;
        telegramDeleted?: boolean;
      }>('/api/delete-item', { queueId });
      await refreshAll();
      const parts = ['Queue'];
      if (res.websiteDeleted) parts.push('Website');
      if (res.telegramDeleted) parts.push('Telegram');
      showToast(`Deleted from ${parts.join(', ')} (re-scan enabled).`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleSaveSettings = async (patch: Partial<AutomationSettings>) => {
    let workingPatch: Record<string, unknown> = {
      ...patch,
      updated_at: new Date().toISOString(),
    };
    let strippedCols: string[] = [];

    for (let attempt = 0; attempt < 12; attempt++) {
      const { error } = await supabase
        .from('automation_settings')
        .update(workingPatch)
        .eq('id', 1);
      if (!error) {
        await refreshAll();
        if (strippedCols.length > 0) {
          showToast(
            `Settings saved (run supabase_setup.sql to persist: ${strippedCols.join(', ')}).`,
            'info'
          );
        } else {
          showToast('Settings saved.');
        }
        return;
      }
      const match =
        error.message.match(/Could not find the '([^']+)' column/i) ||
        error.message.match(/column "([^"]+)" of relation/i);
      if (match && match[1] && match[1] in workingPatch) {
        strippedCols.push(match[1]);
        delete workingPatch[match[1]];
        continue;
      }
      showToast(error.message, 'error');
      return;
    }
  };

  const handleManualPostReel = async (
    platform: 'facebook' | 'instagram' | 'both',
    sourceKey?: string
  ) => {
    if (!session?.access_token) return;
    const res = await fetch('/api/trigger-reel-post', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ platform, source_key: sourceKey || '' }),
    });
    const data = (await res.json()) as { error?: string; workerOnline?: boolean };
    if (!res.ok) {
      showToast(data.error || 'Failed to queue manual Reel post', 'error');
      return;
    }
    const platLabel =
      platform === 'both'
        ? 'Facebook + Instagram'
        : platform === 'instagram'
        ? 'Instagram'
        : 'Facebook';
    showToast(
      data.workerOnline
        ? `Manual ${platLabel} Reel post started on active PC worker!`
        : `Manual ${platLabel} Reel post queued — start worker/fb_daemon.py on PC if offline.`,
      data.workerOnline ? 'success' : 'info'
    );
    await refreshAll();
  };

  const handleClearLogs = async () => {
    await supabase
      .from('automation_logs')
      .delete()
      .neq('id', '00000000-0000-0000-0000-000000000000');
    await refreshAll();
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090d16] text-xs text-slate-400">
        Loading AutoMode...
      </div>
    );
  }

  if (!session) {
    return <LoginScreen />;
  }

  const pendingCount = queue.filter((q) => q.upload_status === 'pending').length;
  const siteName = settings?.site_name || 'AutoMode';
  const siteLogoUrl = settings?.site_logo_url || '';

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-[#090d16] text-slate-100">
      <Sidebar
        activeTab={activeTab}
        onSelect={setActiveTab}
        queueCount={pendingCount}
        siteName={siteName}
        siteLogoUrl={siteLogoUrl}
        scanIntervalMinutes={settings?.scan_interval_minutes ?? 30}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activeTab={activeTab}
          siteName={siteName}
          masterAutoMode={settings?.master_auto_mode ?? true}
          scanIntervalMinutes={settings?.scan_interval_minutes ?? 30}
          lastAutoScanAt={
            settings?.last_auto_scan_at ??
            localStorage.getItem('automode_last_auto_scan_at')
          }
          running={running}
          onToggleAutoMode={handleToggleAutoMode}
          onRunNow={() => handleRunStage('all')}
          onOpenLiveTasks={() => setMobileLiveOpen(true)}
        />

        <main className="flex-1 overflow-y-auto overflow-x-hidden p-3.5 pb-24 sm:p-6 md:pb-6">
          {(activeTab === 'scraper' || activeTab === 'uploader') && (
            <DashboardView
              mode={activeTab}
              sources={sources}
              queue={queue}
              settings={settings}
              busyItemId={busyItemId}
              onAddSource={handleAddSource}
              onDeleteSource={handleDeleteSource}
              onToggleSourceScan={handleToggleSourceScan}
              onManualUpload={handleManualUpload}
              onManualTelegram={handleManualTelegram}
              onUpdateQueueItem={handleUpdateQueueItem}
              onDeleteQueueItem={handleDeleteQueueItem}
              onRunStage={handleRunStage}
              onToggleStageAuto={handleToggleStageAuto}
              onOpenSettings={() => setActiveTab('settings')}
            />
          )}

          {activeTab === 'links' && (
            <DirectLinksView
              queue={queue}
              settings={settings}
              onToggleAutoLink={() => handleToggleStageAuto('auto_link')}
              onApproveLink={handleApproveLink}
            />
          )}

          {activeTab === 'telegram' && (
            <TelegramBotView
              settings={settings}
              queue={queue}
              onSaveTelegram={(payload) =>
                handleSaveSettings({
                  telegram_bot_token: payload.botToken,
                  telegram_chat_id: payload.chatId,
                  telegram_delay_seconds: payload.delaySeconds,
                  telegram_admin_usernames: payload.adminUsernames,
                  telegram_admin_username: payload.adminUsernames[0] || 'aotoadder',
                  tg_welcome_enabled: payload.welcomeEnabled,
                  tg_welcome_message: payload.welcomeMessage,
                  tg_welcome_delete_seconds: payload.welcomeDeleteSeconds,
                  tg_backup_enabled: payload.backupEnabled,
                  tg_backup_group_url: payload.backupGroupUrl,
                  tg_backup_message: payload.backupMessage,
                  tg_backup_interval_hours: payload.backupIntervalHours,
                })
              }
              onTestPost={async () => {
                await callApi('/api/post-telegram', { testMode: true });
                await refreshAll();
                showToast('Test post sent to Telegram!');
              }}
              onToggleAutoTelegram={() => handleToggleStageAuto('auto_telegram')}
              onPostNow={handleManualTelegram}
            />
          )}

          {activeTab === 'facebook' && (
            <FacebookView
              settings={settings}
              history={fbReelsHistory}
              igHistory={igReelsHistory}
              deleteQueue={reelDeleteQueue}
              safePhotos={safePhotos}
              onSaveFbSettings={async (patch) => {
                await handleSaveSettings(patch);
                if (typeof patch.social_media_master_enabled === 'boolean') {
                  await supabase.from('automation_logs').insert({
                    stage: 'SCHEDULER',
                    level: patch.social_media_master_enabled ? 'info' : 'warn',
                    message: patch.social_media_master_enabled
                      ? 'Social Media Master Automation enabled — FB/IG Reels & photo collection resumed.'
                      : 'Social Media Master Automation disabled — all scheduled FB & IG Reels and photo collection halted.',
                  });
                  await refreshAll();
                }
              }}
              onSyncFromFacebook={async (overrides) => {
                if (!session?.access_token) return;
                const res = await fetch('/api/sync-ig-profile', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${session.access_token}`,
                  },
                  body: JSON.stringify(overrides),
                });
                const data = (await res.json()) as { error?: string };
                if (!res.ok) {
                  showToast(data.error || 'Failed to queue Instagram profile sync', 'error');
                  return;
                }
                showToast('Instagram profile sync queued for active PC worker!', 'success');
                await refreshAll();
              }}
              onUploadSafePhotos={async (files) => {
                if (!session?.access_token || files.length === 0) return;
                let uploadedCount = 0;
                for (const file of files) {
                  const fd = new FormData();
                  fd.append('file', file);
                  fd.append('filename', file.name);
                  const res = await fetch('/api/safe-photos-upload', {
                    method: 'POST',
                    headers: {
                      Authorization: `Bearer ${session.access_token}`,
                    },
                    body: fd,
                  });
                  const data = (await res.json()) as { error?: string };
                  if (!res.ok) {
                    showToast(data.error || `Failed to upload ${file.name}`, 'error');
                  } else {
                    uploadedCount++;
                  }
                }
                if (uploadedCount > 0) {
                  showToast(`Uploaded ${uploadedCount} photo(s) to Safe Photos Folder.`, 'success');
                }
                await refreshAll();
              }}
              onDeleteSafePhoto={async (id) => {
                if (!session?.access_token) return;
                const res = await fetch('/api/safe-photos-delete', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${session.access_token}`,
                  },
                  body: JSON.stringify({ id }),
                });
                const data = (await res.json()) as { error?: string };
                if (!res.ok) {
                  showToast(data.error || 'Failed to delete safe photo', 'error');
                  return;
                }
                setSafePhotos((prev) => prev.filter((p) => p.id !== id));
                showToast('Removed photo from Safe Photos Folder & R2.', 'success');
              }}
              onSyncSafePhotos={async () => {
                if (!session?.access_token) return;
                const res = await fetch('/api/safe-photos-sync', {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${session.access_token}`,
                  },
                });
                const data = (await res.json()) as { error?: string; count?: number };
                if (!res.ok) {
                  showToast(data.error || 'Failed to sync Safe Photos Folder', 'error');
                  return;
                }
                await refreshAll();
                showToast(`Safe Photos synced (${data.count ?? 0} files).`, 'success');
              }}
              onTriggerPhotoScrape={async (urls) => {
                if (!session?.access_token) return;
                const res = await fetch('/api/trigger-fb-scrape', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${session.access_token}`,
                  },
                  body: JSON.stringify({ urls, limit: '2' }),
                });
                const data = (await res.json()) as {
                  error?: string;
                  dispatchedCloud?: boolean;
                };
                if (!res.ok) {
                  showToast(data.error || 'Failed to trigger Collect & Send', 'error');
                  return;
                }
                showToast(
                  data.dispatchedCloud
                    ? 'Collect & Send started in Cloud & queued for PC!'
                    : 'Collect & Send queued for active PC worker!',
                  'success'
                );
                await refreshAll();
              }}
              onManualPostReel={handleManualPostReel}
              onSyncReelsHistory={async () => {
                if (!session?.access_token) return;
                const res = await fetch('/api/sync-reels-history', {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${session.access_token}`,
                  },
                });
                const data = (await res.json()) as { error?: string; workerOnline?: boolean };
                if (!res.ok) {
                  showToast(data.error || 'Failed to queue Reels History sync', 'error');
                  return;
                }
                showToast(
                  data.workerOnline
                    ? 'Syncing Reels History with Facebook & Instagram...'
                    : 'Reels History sync queued — start worker/fb_daemon.py on PC.',
                  data.workerOnline ? 'info' : 'info'
                );
                await refreshAll();
              }}
              onDeleteUnifiedReel={async (payload) => {
                if (!session?.access_token) return;
                const res = await fetch('/api/delete-reel', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${session.access_token}`,
                  },
                  body: JSON.stringify(payload),
                });
                const data = (await res.json()) as {
                  error?: string;
                  mode?: 'immediate' | 'queued';
                  workerOnline?: boolean;
                };
                if (!res.ok) {
                  showToast(data.error || 'Failed to delete Reel', 'error');
                  return;
                }
                if (data.mode === 'immediate') {
                  if (payload.fb_history_id) {
                    setFbReelsHistory((prev) => prev.filter((r) => r.id !== payload.fb_history_id));
                  }
                  if (payload.ig_history_id) {
                    setIgReelsHistory((prev) => prev.filter((r) => r.id !== payload.ig_history_id));
                  }
                  showToast('Deleted Reel record.', 'success');
                } else {
                  showToast(
                    data.workerOnline
                      ? 'Deleting live Reel from Facebook/Instagram...'
                      : 'Deletion queued — start worker/fb_daemon.py on PC to remove live post.',
                    data.workerOnline ? 'info' : 'info'
                  );
                }
                await refreshAll();
              }}
            />
          )}

          {activeTab === 'history' && (
            <LogHistoryView
              logs={logs}
              scanIntervalMinutes={settings?.scan_interval_minutes ?? 30}
              onClearHistory={handleClearLogs}
            />
          )}

          {activeTab === 'r2' && (
            <R2StorageView
              settings={settings}
              onSaveR2={handleSaveSettings}
              onRefreshAll={refreshAll}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              settings={settings}
              userEmail={session.user.email || ''}
              onSaveSettings={handleSaveSettings}
              onLogout={async () => {
                await supabase.auth.signOut();
              }}
            />
          )}
        </main>
      </div>

      <LiveTasksPanel
        logs={logs}
        onClearLogs={handleClearLogs}
        mobileOpen={mobileLiveOpen}
        onCloseMobile={() => setMobileLiveOpen(false)}
      />

      <MobileBottomNav
        activeTab={activeTab}
        onSelect={setActiveTab}
        queueCount={pendingCount}
      />

      {toast && (
        <div
          className={`fixed right-4 bottom-20 z-50 max-w-[calc(100vw-2rem)] rounded-xl border bg-[#0f1623] px-4 py-2.5 text-xs font-semibold shadow-2xl md:right-6 md:bottom-6 ${
            toast.variant === 'error'
              ? 'border-rose-500/40 text-rose-300'
              : toast.variant === 'info'
              ? 'border-slate-700 text-slate-200'
              : 'border-emerald-500/40 text-emerald-300'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}

export default App;
