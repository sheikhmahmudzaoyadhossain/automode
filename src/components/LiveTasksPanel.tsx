import { Activity, Trash2, X } from 'lucide-react';
import type { AutomationLog } from '../types/automation';

interface LiveTasksPanelProps {
  logs: AutomationLog[];
  onClearLogs: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

const LEVEL_STYLES: Record<AutomationLog['level'], string> = {
  info: 'text-slate-300',
  success: 'text-emerald-400',
  warn: 'text-amber-300',
  error: 'text-rose-400',
};

const STAGE_BADGES: Record<AutomationLog['stage'], string> = {
  SCRAPER: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  UPLOADER: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  LINK: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  TELEGRAM: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  SCHEDULER: 'bg-slate-700/50 text-slate-300 border-slate-600/40',
};

function LiveTasksBody({ logs }: { logs: AutomationLog[] }) {
  return (
    <div className="flex-1 space-y-2 overflow-y-auto p-3">
      {logs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
          No activity logs yet. Click &ldquo;Run Now&rdquo; to trigger the pipeline.
        </div>
      ) : (
        logs.map((log) => (
          <div
            key={log.id}
            className="rounded-xl border border-slate-800/80 bg-[#090d16] p-2.5 text-xs"
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span
                className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                  STAGE_BADGES[log.stage]
                }`}
              >
                {log.stage}
              </span>
              <span className="font-mono text-[10px] text-slate-500">
                [{formatTime(log.created_at)}]
              </span>
            </div>
            <p className={`leading-relaxed break-words ${LEVEL_STYLES[log.level]}`}>
              {log.message}
            </p>
          </div>
        ))
      )}
    </div>
  );
}

export function LiveTasksPanel({
  logs,
  onClearLogs,
  mobileOpen = false,
  onCloseMobile,
}: LiveTasksPanelProps) {
  return (
    <>
      <aside className="hidden w-80 shrink-0 flex-col border-l border-slate-800/80 bg-[#0b1120] xl:flex">
        <div className="flex h-16 items-center justify-between border-b border-slate-800/80 px-4">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-400" />
            <h2 className="text-xs font-bold tracking-wide text-white uppercase">
              Status &amp; Live Tasks
            </h2>
            <span className="flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-400 ring-1 ring-emerald-500/30">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              LIVE
            </span>
          </div>
          <button
            type="button"
            onClick={onClearLogs}
            title="Clear logs"
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-800 hover:text-slate-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>

        <LiveTasksBody logs={logs} />
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/70 backdrop-blur-sm sm:items-end xl:hidden">
          <div
            className="flex h-[78vh] w-full flex-col rounded-t-2xl border-t border-slate-800 bg-[#0b1120] shadow-2xl sm:h-full sm:w-80 sm:rounded-none sm:border-t-0 sm:border-l"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-800/80 px-4">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-bold tracking-wide text-white uppercase">
                  Status &amp; Live Tasks
                </h2>
                <span className="flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-400 ring-1 ring-emerald-500/30">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  LIVE
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={onClearLogs}
                  title="Clear logs"
                  className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-800 hover:text-slate-300"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={onCloseMobile}
                  title="Close"
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <LiveTasksBody logs={logs} />
          </div>
        </div>
      )}
    </>
  );
}
