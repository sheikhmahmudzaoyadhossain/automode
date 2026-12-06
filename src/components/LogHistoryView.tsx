import { useMemo, useState } from 'react';
import { History, Trash2 } from 'lucide-react';
import type { AutomationLog } from '../types/automation';

interface LogHistoryViewProps {
  logs: AutomationLog[];
  scanIntervalMinutes: number;
  onClearHistory: () => Promise<void>;
}

type FilterMode = 'scans' | 'new_content' | 'all';

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const datePart = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return `${datePart} • ${timePart}`;
}

function parseScanEntry(log: AutomationLog, scanIntervalMinutes: number) {
  const msg = log.message;
  const triggerMatch = msg.match(/^\[(Manual|Auto \([^)]+\))\]/);
  const trigger = triggerMatch
    ? triggerMatch[1]
    : log.stage === 'SCHEDULER'
    ? `Auto (${scanIntervalMinutes}-min)`
    : 'Manual';

  // Extract [SourceName | https://...] or [SourceName]
  const srcMatch = msg.match(/\[([^\]|]+)\s*\|\s*(https?:\/\/[^\]]+)\]/);
  const simpleSrcMatch = !srcMatch ? msg.match(/^\[([^\]]+)\]/) : null;
  let sourceLabel = srcMatch
    ? `${srcMatch[1].trim()} (${srcMatch[2].replace(/^https?:\/\//, '')})`
    : simpleSrcMatch
    ? simpleSrcMatch[1]
    : 'Pipeline';

  // Clean up if simpleSrcMatch captured trigger
  if (sourceLabel === trigger) {
    sourceLabel = 'All Sources';
  }

  const newMatch = msg.match(/(\d+)\s+new\s+(?:content|queued)/i);
  const newCount = newMatch ? Number(newMatch[1]) : null;

  const dupMatch = msg.match(/(\d+)\s+duplicates?\s+skipped/i);
  const dupCount = dupMatch ? Number(dupMatch[1]) : null;

  return { trigger, sourceLabel, newCount, dupCount };
}

export function LogHistoryView({
  logs,
  scanIntervalMinutes,
  onClearHistory,
}: LogHistoryViewProps) {
  const [filter, setFilter] = useState<FilterMode>('scans');

  const filtered = useMemo(() => {
    return logs.filter((log) => {
      if (filter === 'all') return true;
      if (filter === 'scans') return log.stage === 'SCRAPER';
      const { newCount } = parseScanEntry(log, scanIntervalMinutes);
      return log.stage === 'SCRAPER' && newCount !== null && newCount > 0;
    });
  }, [logs, filter, scanIntervalMinutes]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:p-5">
        <div className="flex items-center gap-3">
          <History className="h-4 w-4 shrink-0 text-emerald-400" />
          <div>
            <h2 className="text-sm font-bold text-white">Scan &amp; Activity Log History</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Complete timeline of automatic 30-min and manual scans.
            </p>
          </div>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="flex flex-wrap rounded-xl border border-slate-800 bg-[#090d16] p-1 text-xs">
            {(
              [
                { id: 'scans', label: 'Scans Only' },
                { id: 'new_content', label: 'With New Content' },
                { id: 'all', label: 'All Logs' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-lg px-2.5 py-1.5 font-semibold transition sm:py-1 ${
                  filter === tab.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onClearHistory}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 sm:w-auto sm:py-1.5"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear History
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        {/* Mobile Stacked Log Cards */}
        <div className="divide-y divide-slate-800/60 md:hidden">
          {filtered.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No matching log entries found.
            </div>
          ) : (
            filtered.map((log) => {
              const { trigger, sourceLabel, newCount, dupCount } = parseScanEntry(
                log,
                scanIntervalMinutes
              );
              const resultLabel =
                newCount === null
                  ? log.stage
                  : newCount === 0
                  ? '0 Content'
                  : newCount === 1
                  ? '1 Content'
                  : `${newCount} Contents`;

              const resultClasses =
                log.level === 'error'
                  ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                  : newCount !== null && newCount > 0
                  ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-800 text-slate-300';

              return (
                <div key={log.id} className="space-y-2 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-slate-400">
                      {formatTimestamp(log.created_at)}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${resultClasses}`}
                      >
                        {resultLabel}
                      </span>
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold ${
                          trigger.startsWith('Auto')
                            ? 'bg-sky-500/15 text-sky-300'
                            : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {trigger}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-slate-200 break-words">
                    <span>{sourceLabel}</span>
                    {dupCount !== null && dupCount > 0 && (
                      <span className="text-[11px] text-slate-500">({dupCount} skipped)</span>
                    )}
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-400 break-words">
                    {log.message}
                  </p>
                </div>
              );
            })
          )}
        </div>

        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800/80 bg-[#0b1120] text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-4 py-3">Date &amp; Time</th>
                <th className="px-4 py-3">Source Website</th>
                <th className="px-4 py-3">Result</th>
                <th className="px-4 py-3">Trigger Type</th>
                <th className="px-4 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                    No matching log entries found.
                  </td>
                </tr>
              ) : (
                filtered.map((log) => {
                  const { trigger, sourceLabel, newCount, dupCount } = parseScanEntry(
                    log,
                    scanIntervalMinutes
                  );
                  const resultLabel =
                    newCount === null
                      ? log.stage
                      : newCount === 0
                      ? '0 Content'
                      : newCount === 1
                      ? '1 Content'
                      : `${newCount} Contents`;

                  const resultClasses =
                    log.level === 'error'
                      ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                      : newCount !== null && newCount > 0
                      ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                      : 'border-slate-700 bg-slate-800 text-slate-300';

                  return (
                    <tr key={log.id} className="transition hover:bg-slate-800/25">
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-300">
                        {formatTimestamp(log.created_at)}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-200">
                        {sourceLabel}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${resultClasses}`}
                          >
                            {resultLabel}
                          </span>
                          {dupCount !== null && dupCount > 0 && (
                            <span className="text-[11px] text-slate-500">
                              ({dupCount} skipped)
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold ${
                            trigger.startsWith('Auto')
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {trigger}
                        </span>
                      </td>
                      <td className="max-w-md truncate px-4 py-3 text-slate-400" title={log.message}>
                        {log.message}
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
