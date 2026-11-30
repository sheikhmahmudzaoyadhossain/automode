import { useEffect, useState } from 'react';
import { Clock, Play, RefreshCw } from 'lucide-react';
import type { NavTab } from '../types/automation';

interface TopBarProps {
  activeTab: NavTab;
  masterAutoMode: boolean;
  scanIntervalMinutes: number;
  running: boolean;
  onToggleAutoMode: () => void;
  onRunNow: () => void;
}

const TAB_TITLES: Record<NavTab, string> = {
  scraper: 'Scraper & Pipeline',
  uploader: 'Auto Uploader',
  links: 'Direct Links',
  telegram: 'Telegram Bot',
  facebook: 'Facebook Page',
  settings: 'Settings',
};

export function TopBar({
  activeTab,
  masterAutoMode,
  scanIntervalMinutes,
  running,
  onToggleAutoMode,
  onRunNow,
}: TopBarProps) {
  const [secondsLeft, setSecondsLeft] = useState(scanIntervalMinutes * 60);

  useEffect(() => {
    setSecondsLeft(scanIntervalMinutes * 60);
  }, [scanIntervalMinutes]);

  useEffect(() => {
    if (!masterAutoMode) return;
    const timer = setInterval(() => {
      setSecondsLeft((prev) => (prev <= 1 ? scanIntervalMinutes * 60 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [masterAutoMode, scanIntervalMinutes]);

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const secs = String(secondsLeft % 60).padStart(2, '0');

  return (
    <header className="flex h-16 shrink-0 items-center justify-between border-b border-slate-800/80 bg-[#0b1120]/90 px-6 backdrop-blur">
      <div className="flex items-center gap-2 text-sm">
        <span className="text-slate-500">AutoMode</span>
        <span className="text-slate-600">/</span>
        <span className="font-semibold text-white">{TAB_TITLES[activeTab]}</span>
      </div>

      <div className="flex items-center gap-3">
        {/* 30-Min Auto-Scan Countdown Badge */}
        <div className="hidden items-center gap-2 rounded-full border border-slate-800 bg-[#090d16] px-3 py-1.5 text-xs text-slate-300 sm:flex">
          <Clock className="h-3.5 w-3.5 text-emerald-400" />
          <span>
            {masterAutoMode
              ? `${scanIntervalMinutes}-Min Auto-Scan Active (${mins}:${secs})`
              : 'Auto-Scan Paused'}
          </span>
        </div>

        {/* Glowing AUTO MODE Master Toggle */}
        <button
          type="button"
          onClick={onToggleAutoMode}
          className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold tracking-wide transition ${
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
          AUTO MODE {masterAutoMode ? 'ON' : 'OFF'}
        </button>

        {/* Manual Run Now Trigger */}
        <button
          type="button"
          disabled={running}
          onClick={onRunNow}
          className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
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
