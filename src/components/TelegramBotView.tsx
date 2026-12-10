import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { Plus, Save, Send, X } from 'lucide-react';
import type { AutomationQueueItem, AutomationSettings } from '../types/automation';
import { StageToggle } from './StageToggle';

interface TelegramBotViewProps {
  settings: AutomationSettings | null;
  queue: AutomationQueueItem[];
  onSaveTelegram: (
    botToken: string,
    chatId: string,
    delaySeconds: number,
    adminUsernames: string[]
  ) => Promise<void>;
  onTestPost: () => Promise<void>;
  onToggleAutoTelegram: () => Promise<void>;
  onPostNow: (queueId: string) => Promise<void>;
}

export function TelegramBotView({
  settings,
  queue,
  onSaveTelegram,
  onTestPost,
  onToggleAutoTelegram,
  onPostNow,
}: TelegramBotViewProps) {
  const [botToken, setBotToken] = useState(settings?.telegram_bot_token ?? '');
  const [chatId, setChatId] = useState(settings?.telegram_chat_id ?? '@dekhbinaki');
  const [delaySeconds, setDelaySeconds] = useState(
    String(settings?.telegram_delay_seconds ?? 3.5)
  );
  const [adminUsernames, setAdminUsernames] = useState<string[]>(() => {
    const rawList = Array.isArray(settings?.telegram_admin_usernames)
      ? settings.telegram_admin_usernames
      : [];
    const cleaned = rawList
      .map((u) => String(u).trim().replace(/^@+/, '').toLowerCase())
      .filter(Boolean);
    if (cleaned.length > 0) return Array.from(new Set(cleaned));
    const single = (settings?.telegram_admin_username || 'aotoadder')
      .trim()
      .replace(/^@+/, '')
      .toLowerCase();
    return single ? [single] : ['aotoadder'];
  });
  const [newAdminInput, setNewAdminInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const waitingApproval = queue.filter(
    (q) => q.upload_status === 'uploaded' && q.link_status === 'ready' && q.telegram_status !== 'posted'
  );
  const postedHistory = queue.filter((q) => q.telegram_status === 'posted');

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveTelegram(
        botToken.trim(),
        chatId.trim(),
        Number(delaySeconds) || 3.5,
        adminUsernames.length > 0 ? adminUsernames : ['aotoadder']
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAddAdmin = async () => {
    const normalized = newAdminInput.trim().replace(/^@+/, '').toLowerCase();
    if (!normalized) return;
    if (adminUsernames.includes(normalized)) {
      setNewAdminInput('');
      return;
    }
    const nextList = [...adminUsernames, normalized];
    setAdminUsernames(nextList);
    setNewAdminInput('');
    await onSaveTelegram(
      botToken.trim(),
      chatId.trim(),
      Number(delaySeconds) || 3.5,
      nextList
    );
  };

  const handleRemoveAdmin = async (username: string) => {
    const nextList = adminUsernames.filter((u) => u !== username);
    setAdminUsernames(nextList);
    await onSaveTelegram(
      botToken.trim(),
      chatId.trim(),
      Number(delaySeconds) || 3.5,
      nextList
    );
  };

  const handleAdminKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleAddAdmin();
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      await onTestPost();
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="text-sm font-bold text-white">Telegram Bot Configuration</h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Uses &lt;tg-spoiler&gt; quote box + large bottom thumbnail preview.
              </p>
            </div>
            <StageToggle
              label="Telegram Bot"
              isAuto={settings?.auto_telegram ?? true}
              onToggle={onToggleAutoTelegram}
            />
          </div>
          <button
            type="button"
            disabled={testing}
            onClick={handleTest}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50 sm:w-auto"
          >
            <Send className="h-3.5 w-3.5" />
            {testing ? 'Sending Test...' : 'Send Spoiler Test Post'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Bot Token (stored in Supabase)
            </label>
            <input
              type="password"
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              placeholder="Paste Telegram Bot Token (leave blank to use server env)"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Target Channel / Group
            </label>
            <input
              type="text"
              required
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              placeholder="@dekhbinaki"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Anti-Flood Delay (seconds)
            </label>
            <input
              type="number"
              step="0.5"
              min="1"
              value={delaySeconds}
              onChange={(e) => setDelaySeconds(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Authorized Inbox Admin Usernames
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={newAdminInput}
                onChange={(e) => setNewAdminInput(e.target.value)}
                onKeyDown={handleAdminKeyDown}
                placeholder="Add username (e.g. @aotoadder)"
                className="flex-1 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={() => void handleAddAdmin()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25"
              >
                <Plus className="h-3.5 w-3.5" />
                Add User
              </button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {adminUsernames.map((u) => (
                <span
                  key={u}
                  className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300"
                >
                  @{u}
                  <button
                    type="button"
                    onClick={() => void handleRemoveAdmin(u)}
                    title={`Remove @${u}`}
                    className="rounded-full p-0.5 text-emerald-400 hover:bg-emerald-500/20 hover:text-rose-300"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500">
              Only the approved usernames above can send videos or albums to the bot inbox; any other sender is ignored.
            </p>
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save Telegram Config'}
        </button>
      </form>

      <div className="space-y-3 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6">
        <h3 className="text-sm font-bold text-white">Bot Inbox Workflow &amp; Commands</h3>
        <div className="grid grid-cols-1 gap-3 text-xs text-slate-300 md:grid-cols-2">
          <div className="space-y-1.5 rounded-xl border border-slate-800 bg-[#090d16] p-3.5">
            <div className="font-bold text-emerald-300">1. Send Buffered Media Blocks</div>
            <p className="leading-relaxed text-slate-400">
              Approved admins can send a custom thumbnail photo (with optional caption), a standalone title message, and 1 or more videos (queued in order as <code className="text-slate-200">Part 1</code>, <code className="text-slate-200">Part 2</code>...). Captions on forwarded/video messages are ignored; titles come strictly from the custom thumbnail caption or standalone text in the block. Separate multiple blocks with <code className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">...</code> on its own message.
            </p>
          </div>
          <div className="space-y-1.5 rounded-xl border border-slate-800 bg-[#090d16] p-3.5">
            <div className="font-bold text-sky-300">2. Trigger &amp; Manage Queue</div>
            <ul className="space-y-1 text-slate-400">
              <li>
                <code className="text-emerald-300">/upload</code> or <code className="text-emerald-300">/push</code> — Process pending <code className="text-slate-200">...</code> blocks into Video Queue (strictly skips already-queued duplicates).
              </li>
              <li>
                <code className="text-sky-300">/status</code> — Check pending buffered items &amp; blocks.
              </li>
              <li>
                <code className="text-rose-300">/clear</code> — Clear un-queued items from the buffer.
              </li>
            </ul>
          </div>
        </div>
      </div>

      {waitingApproval.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-amber-500/30 bg-[#0f1623]">
          <div className="border-b border-slate-800/80 px-5 py-4">
            <h3 className="text-sm font-bold text-amber-300">
              Waiting Approval / Ready to Post ({waitingApproval.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-800/60">
            {waitingApproval.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5"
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
                <button
                  type="button"
                  onClick={() => onPostNow(item.id)}
                  className="w-full shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 sm:w-auto sm:py-1.5"
                >
                  Approve &amp; Post
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0f1623]">
        <div className="border-b border-slate-800/80 px-5 py-4">
          <h3 className="text-sm font-bold text-white">
            Posted History ({postedHistory.length})
          </h3>
        </div>
        <div className="divide-y divide-slate-800/60">
          {postedHistory.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No Telegram posts recorded yet.
            </div>
          ) : (
            postedHistory.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5"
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
                <span className="self-start shrink-0 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300 sm:self-auto">
                  msg #{item.telegram_message_id || 'OK'}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
