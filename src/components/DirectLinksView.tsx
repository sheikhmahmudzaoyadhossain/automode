import { useState } from 'react';
import { Check, CheckCircle2, Copy, Download, ExternalLink } from 'lucide-react';
import type { AutomationQueueItem, AutomationSettings } from '../types/automation';
import { StageToggle } from './StageToggle';

interface DirectLinksViewProps {
  queue: AutomationQueueItem[];
  settings: AutomationSettings | null;
  onToggleAutoLink: () => Promise<void>;
  onApproveLink: (queueId: string) => Promise<void>;
}

function downloadTxt(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function DirectLinksView({
  queue,
  settings,
  onToggleAutoLink,
  onApproveLink,
}: DirectLinksViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const uploaded = queue.filter((q) => Boolean(q.destination_url));

  const handleCopy = async (id: string, url: string) => {
    await navigator.clipboard.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const exportShareable = () => {
    const content = uploaded
      .map((item, i) => `${i + 1}. ${item.title}\n${item.destination_url}\n`)
      .join('\n');
    downloadTxt('shareable_links.txt', content);
  };

  const exportLinksOnly = () => {
    const content = uploaded.map((item) => item.destination_url).join('\n') + '\n';
    downloadTxt('links_only.txt', content);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h2 className="text-sm font-bold text-white">
              Direct Links ({uploaded.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Shareable /v/:id URLs with rich thumbnail link previews.
            </p>
          </div>
          <StageToggle
            label="Direct Links"
            isAuto={settings?.auto_link ?? true}
            onToggle={onToggleAutoLink}
          />
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <button
            type="button"
            disabled={uploaded.length === 0}
            onClick={exportShareable}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50 sm:flex-none"
          >
            <Download className="h-3.5 w-3.5 text-emerald-400" />
            Export shareable_links.txt
          </button>
          <button
            type="button"
            disabled={uploaded.length === 0}
            onClick={exportLinksOnly}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:flex-none"
          >
            <Download className="h-3.5 w-3.5" />
            Export links_only.txt
          </button>
        </div>
      </div>

      <div className="divide-y divide-slate-800/60 overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        {uploaded.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No uploaded videos with direct links yet.
          </div>
        ) : (
          uploaded.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5"
            >
              <div className="flex min-w-0 items-center gap-3">
                <img
                  src={item.thumbnail_url}
                  alt={item.title}
                  className="h-12 w-20 shrink-0 rounded-lg border border-slate-800 object-cover sm:h-10 sm:w-16"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-white">{item.title}</div>
                  <div className="truncate font-mono text-[11px] text-emerald-400">
                    {item.destination_url}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {item.link_status !== 'ready' ? (
                  <button
                    type="button"
                    onClick={() => onApproveLink(item.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve Link
                  </button>
                ) : (
                  <span className="rounded-md bg-emerald-500/15 px-2 py-1 text-[10px] font-bold text-emerald-300">
                    READY
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => handleCopy(item.id, item.destination_url!)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                >
                  {copiedId === item.id ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy
                    </>
                  )}
                </button>
                <a
                  href={item.destination_url!}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:text-white"
                >
                  Open
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
