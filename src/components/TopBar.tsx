import { useEffect, useRef, useState } from 'react';
import { Activity, Clock, Play, RefreshCw } from 'lucide-react';
import type { NavTab } from '../types/automation';

interface TopBarProps {
  activeTab: NavTab;
  siteName: string;
  masterAutoMode: boolean;
  scanIntervalMinutes: number;
  lastAutoScanAt: string | null;
  running: boolean;
  onToggleAutoMode: () => void;
  onRunNow: () => void;
  onAutoScanTrigger: () => void;
  onOpenLiveTasks: () => void;
}

const TAB_TITLES: Record<NavTab, string> = {
  scraper: 'Scrape Website',
  uploader: 'Auto Uploader',
  links: 'Direct Links',
  telegram: 'Telegram Bot',
  facebook: 'Facebook Page',
  instagram: 'Instagram',
  history: 'Log History',
  r2: 'R2 Storage',
  settings: 'Settings',
};

function computeRemainingSeconds(
  lastAutoScanAt: string | null,
  scanIntervalMinutes: number
): number | null {
  if (!lastAutoScanAt) return null;
  const lastMs = new Date(lastAutoScanAt).getTime();
  if (Number.isNaN(lastMs)) return null;
  const intervalMs = Math.max(scanIntervalMinutes, 1) * 60 * 1000;
  const nextScanTime = lastMs + intervalMs;
  return Math.max(0, Math.floor((nextScanTime - Date.now()) / 1000));
}

function formatCountdown(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function TopBar({
  activeTab,
  siteName,
  masterAutoMode,
  scanIntervalMinutes,
  lastAutoScanAt,
  running,
  onToggleAutoMode,
  onRunNow,
  onAutoScanTrigger,
  onOpenLiveTasks,
}: TopBarProps) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(() =>
    computeRemainingSeconds(lastAutoScanAt, scanIntervalMinutes)
  );
  const triggeredForCycleRef = useRef<string | null>(null);

  useEffect(() => {
    if (!masterAutoMode) {
      triggeredForCycleRef.current = null;
    }
  }, [masterAutoMode, lastAutoScanAt]);

  useEffect(() => {
    const checkAndTick = () => {
      const rem = computeRemainingSeconds(lastAutoScanAt, scanIntervalMinutes);
      setSecondsLeft(rem);
      if (
        masterAutoMode &&
        lastAutoScanAt &&
        rem !== null &&
        rem <= 0 &&
        !running &&
        triggeredForCycleRef.current !== lastAutoScanAt
      ) {
        triggeredForCycleRef.current = lastAutoScanAt;
        onAutoScanTrigger();
      }
    };

    checkAndTick();
    if (!masterAutoMode || !lastAutoScanAt) return;
    const timer = setInterval(checkAndTick, 1000);
    return () => clearInterval(timer);
  }, [masterAutoMode, scanIntervalMinutes, lastAutoScanAt, running, onAutoScanTrigger]);

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0b1120]/90 px-3 backdrop-blur sm:h-16 sm:px-6">
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="hidden truncate text-slate-500 sm:inline">{siteName || 'AutoMode'}</span>
        <span className="hidden text-slate-600 sm:inline">/</span>
        <span className="truncate font-semibold text-white">{TAB_TITLES[activeTab]}</span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-3">
        <div className="hidden items-center gap-2 rounded-full border border-slate-800 bg-[#090d16] px-3 py-1.5 text-xs text-slate-300 lg:flex">
          <Clock className="h-3.5 w-3.5 text-emerald-400" />
          <span>
            {masterAutoMode
              ? running
                ? `${scanIntervalMinutes}-Min Auto-Scan Active (Scanning...)`
                : secondsLeft !== null
                ? `${scanIntervalMinutes}-Min Auto-Scan Active (${formatCountdown(secondsLeft)})`
                : `${scanIntervalMinutes}-Min Auto-Scan Active (Syncing...)`
              : 'Auto-Scan Paused'}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenLiveTasks}
          title="Status & Live Tasks"
          className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-[#090d16] px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-emerald-500/40 xl:hidden"
        >
          <Activity className="h-3.5 w-3.5 text-emerald-400" />
          <span className="hidden sm:inline">Live</span>
        </button>

        <button
          type="button"
          onClick={onToggleAutoMode}
          className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[11px] font-bold tracking-wide transition sm:gap-2 sm:px-3.5 sm:text-xs ${
            masterAutoMode
              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.28)]'
              : 'border-slate-700 bg-slate-800/70 text-slate-400'
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              masterAutoMode ? 'animate-pulse bg-emerald-400' : 'bg-slate-500'
            }`}
          />
          <span>
            AUTO <span className="hidden sm:inline">MODE </span>
            {masterAutoMode ? 'ON' : 'OFF'}
          </span>
        </button>

        <button
          type="button"
          disabled={running}
          onClick={onRunNow}
          className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60 sm:px-3.5 sm:text-xs"
        >
          {running ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current" />
          )}
          {running ? 'Running...' : 'Run Now'}
        </button>
      </div>
    </header>
  );
}
