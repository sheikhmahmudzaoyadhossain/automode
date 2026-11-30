import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { callApi, supabase } from './lib/supabase';
import type {
  AutomationLog,
  AutomationQueueItem,
  AutomationSettings,
  AutomationSource,
  NavTab,
} from './types/automation';
import { LoginScreen } from './components/LoginScreen';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { LiveTasksPanel } from './components/LiveTasksPanel';
import { DashboardView } from './components/DashboardView';
import { DirectLinksView } from './components/DirectLinksView';
import { TelegramBotView } from './components/TelegramBotView';
import { FacebookView } from './components/FacebookView';
import { SettingsView } from './components/SettingsView';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('scraper');
  const [sources, setSources] = useState<AutomationSource[]>([]);
  const [queue, setQueue] = useState<AutomationQueueItem[]>([]);
  const [settings, setSettings] = useState<AutomationSettings | null>(null);
  const [logs, setLogs] = useState<AutomationLog[]>([]);

  const [running, setRunning] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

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

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const refreshAll = useCallback(async () => {
    if (!session) return;
    const [srcRes, qRes, setRes, logRes] = await Promise.all([
      supabase.from('automation_sources').select('*').order('created_at', { ascending: true }),
      supabase.from('automation_queue').select('*').order('created_at', { ascending: false }).limit(200),
      supabase.from('automation_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('automation_logs').select('*').order('created_at', { ascending: false }).limit(60),
    ]);
    if (srcRes.data) setSources(srcRes.data as AutomationSource[]);
    if (qRes.data) setQueue(qRes.data as AutomationQueueItem[]);
    if (setRes.data) setSettings(setRes.data as AutomationSettings);
    if (logRes.data) setLogs(logRes.data as AutomationLog[]);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    void refreshAll();
    const timer = setInterval(() => {
      void refreshAll();
    }, 8000);
    return () => clearInterval(timer);
  }, [session, refreshAll]);

  const handleToggleAutoMode = async () => {
    if (!settings) return;
    const next = !settings.master_auto_mode;
    const { error } = await supabase
      .from('automation_settings')
      .update({ master_auto_mode: next, updated_at: new Date().toISOString() })
      .eq('id', 1);
    if (error) {
      showToast(error.message);
      return;
    }
    setSettings({ ...settings, master_auto_mode: next });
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
      showToast(error.message);
      return;
    }
    setSettings({ ...settings, [field]: next });
    showToast(`${field.replace('auto_', '').toUpperCase()} set to ${next ? 'AUTO' : 'MANUAL'}`);
  };

  const handleRunStage = async (stage: 'all' | 'scrape' | 'upload' | 'link' | 'telegram') => {
    setRunning(true);
    try {
      await callApi('/api/run-pipeline', { stage });
      await refreshAll();
      showToast(`Pipeline (${stage}) completed.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleAddSource = async (
    name: string,
    url: string,
    sourceType: 'blogger' | 'generic'
  ) => {
    const { error } = await supabase.from('automation_sources').insert({
      name,
      url,
      source_type: sourceType,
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

  const handleDeleteQueueItem = async (queueId: string) => {
    setBusyItemId(queueId);
    try {
      await supabase.from('automation_queue').delete().eq('id', queueId);
      await refreshAll();
    } finally {
      setBusyItemId(null);
    }
  };

  const handleSaveSettings = async (patch: Partial<AutomationSettings>) => {
    const { error } = await supabase
      .from('automation_settings')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', 1);
    if (error) showToast(error.message);
    else {
      await refreshAll();
      showToast('Settings saved.');
    }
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
    <div className="flex h-screen overflow-hidden bg-[#090d16] text-slate-100">
      <Sidebar
        activeTab={activeTab}
        onSelect={setActiveTab}
        queueCount={pendingCount}
        siteName={siteName}
        siteLogoUrl={siteLogoUrl}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activeTab={activeTab}
          siteName={siteName}
          masterAutoMode={settings?.master_auto_mode ?? true}
          scanIntervalMinutes={settings?.scan_interval_minutes ?? 30}
          running={running}
          onToggleAutoMode={handleToggleAutoMode}
          onRunNow={() => handleRunStage('all')}
        />

        <main className="flex-1 overflow-y-auto p-6">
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
              onSaveTelegram={(token, chatId, delay) =>
                handleSaveSettings({
                  telegram_bot_token: token,
                  telegram_chat_id: chatId,
                  telegram_delay_seconds: delay,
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

          {activeTab === 'facebook' && <FacebookView />}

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

      <LiveTasksPanel logs={logs} onClearLogs={handleClearLogs} />

      {toast && (
        <div className="fixed right-6 bottom-6 z-50 rounded-xl border border-emerald-500/40 bg-[#0f1623] px-4 py-2.5 text-xs font-semibold text-emerald-300 shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
