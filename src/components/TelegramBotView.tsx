import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Plus, Save, Send, X } from 'lucide-react';
import type { AutomationQueueItem, AutomationSettings } from '../types/automation';
import { StageToggle } from './StageToggle';

const DEFAULT_WELCOME_TEMPLATE =
  "Welcome to our community {mention}! Here we try to find everything for you so stay tuned and enjoy your content and don't forget to invite your friend.\n" +
  'আমাদের কমিউনিটিতে আপনাকে স্বাগতম {mention}। এখানে আমরা আপনার জন্য প্রয়োজনীয় সবকিছু খুঁজে বের করার চেষ্টা করি, তাই আমাদের সাথেই থাকুন, কন্টেন্ট উপভোগ করুন এবং আপনার বন্ধুদেরও আমন্ত্রণ জানাতে ভুলবেন না।';

const DEFAULT_BACKUP_TEMPLATE =
  '📢 Join our Backup Group so you never miss updates:\n👉 {backup_link}';

export interface TelegramSavePayload {
  botToken: string;
  chatId: string;
  delaySeconds: number;
  adminUsernames: string[];
  welcomeEnabled: boolean;
  welcomeMessage: string;
  welcomeDeleteSeconds: number;
  backupEnabled: boolean;
  backupGroupUrl: string;
  backupMessage: string;
  backupIntervalHours: number;
}

interface TelegramBotViewProps {
  settings: AutomationSettings | null;
  queue: AutomationQueueItem[];
  onSaveTelegram: (payload: TelegramSavePayload) => Promise<void>;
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
  const [welcomeEnabled, setWelcomeEnabled] = useState(
    settings?.tg_welcome_enabled ?? true
  );
  const [welcomeMessage, setWelcomeMessage] = useState(
    settings?.tg_welcome_message || DEFAULT_WELCOME_TEMPLATE
  );
  const [welcomeDeleteSeconds, setWelcomeDeleteSeconds] = useState(
    String(settings?.tg_welcome_delete_seconds ?? 10)
  );
  const [backupEnabled, setBackupEnabled] = useState(
    settings?.tg_backup_enabled ?? false
  );
  const [backupGroupUrl, setBackupGroupUrl] = useState(
    settings?.tg_backup_group_url ?? ''
  );
  const [backupMessage, setBackupMessage] = useState(
    settings?.tg_backup_message || DEFAULT_BACKUP_TEMPLATE
  );
  const [backupIntervalHours, setBackupIntervalHours] = useState(
    String(settings?.tg_backup_interval_hours ?? 24)
  );
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  // Sync form state when settings first load or refresh from Supabase
  useEffect(() => {
    if (!settings) return;
    setBotToken(settings.telegram_bot_token ?? '');
    setChatId(settings.telegram_chat_id ?? '@dekhbinaki');
    setDelaySeconds(String(settings.telegram_delay_seconds ?? 3.5));
    setWelcomeEnabled(settings.tg_welcome_enabled ?? true);
    setWelcomeMessage(settings.tg_welcome_message || DEFAULT_WELCOME_TEMPLATE);
    setWelcomeDeleteSeconds(String(settings.tg_welcome_delete_seconds ?? 10));
    setBackupEnabled(settings.tg_backup_enabled ?? false);
    setBackupGroupUrl(settings.tg_backup_group_url ?? '');
    setBackupMessage(settings.tg_backup_message || DEFAULT_BACKUP_TEMPLATE);
    setBackupIntervalHours(String(settings.tg_backup_interval_hours ?? 24));
  }, [settings?.updated_at]);

  const waitingApproval = queue.filter(
    (q) => q.upload_status === 'uploaded' && q.link_status === 'ready' && q.telegram_status !== 'posted'
  );
  const postedHistory = queue.filter((q) => q.telegram_status === 'posted');

  const buildPayload = (adminsOverride?: string[]): TelegramSavePayload => ({
    botToken: botToken.trim(),
    chatId: chatId.trim(),
    delaySeconds: Number(delaySeconds) || 3.5,
    adminUsernames:
      (adminsOverride ?? adminUsernames).length > 0
        ? adminsOverride ?? adminUsernames
        : ['aotoadder'],
    welcomeEnabled,
    welcomeMessage: welcomeMessage.trim() || DEFAULT_WELCOME_TEMPLATE,
    welcomeDeleteSeconds: Math.max(Number(welcomeDeleteSeconds) || 10, 3),
    backupEnabled,
    backupGroupUrl: backupGroupUrl.trim(),
    backupMessage: backupMessage.trim() || DEFAULT_BACKUP_TEMPLATE,
    backupIntervalHours: Math.max(Number(backupIntervalHours) || 24, 1),
  });

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveTelegram(buildPayload());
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
    await onSaveTelegram(buildPayload(nextList));
  };

  const handleRemoveAdmin = async (username: string) => {
    const nextList = adminUsernames.filter((u) => u !== username);
    setAdminUsernames(nextList);
    await onSaveTelegram(buildPayload(nextList));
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

        <div className="grid grid-cols-1 gap-4 border-t border-slate-800/80 pt-4 md:grid-cols-2">
          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#090d16] p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-white">Group Welcome Message (Auto-Delete)</h3>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Tags joined members ({'{mention}'}, {'{username}'}, {'{first_name}'}) and deletes after delay.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWelcomeEnabled((v) => !v)}
                className={`rounded-full px-3 py-1 text-[11px] font-bold transition ${
                  welcomeEnabled
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}
              >
                {welcomeEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">
                Welcome Template
              </label>
              <textarea
                rows={4}
                value={welcomeMessage}
                onChange={(e) => setWelcomeMessage(e.target.value)}
                className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">
                Auto-Delete Delay (seconds)
              </label>
              <input
                type="number"
                min="3"
                value={welcomeDeleteSeconds}
                onChange={(e) => setWelcomeDeleteSeconds(e.target.value)}
                className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#090d16] p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-white">Backup Group Auto-Post &amp; Pin</h3>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Posts backup notice on schedule, unpins/deletes previous post, and pins the new one.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBackupEnabled((v) => !v)}
                className={`rounded-full px-3 py-1 text-[11px] font-bold transition ${
                  backupEnabled
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}
              >
                {backupEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">
                Backup Group Link
              </label>
              <input
                type="url"
                value={backupGroupUrl}
                onChange={(e) => setBackupGroupUrl(e.target.value)}
                placeholder="https://t.me/+YourBackupGroupLink"
                className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">
                Backup Message Template (supports {'{backup_link}'}, {'{link}'}, {'{group_link}'})
              </label>
              <textarea
                rows={3}
                value={backupMessage}
                onChange={(e) => setBackupMessage(e.target.value)}
                className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
              />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex-1">
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Interval (hours)
                </label>
                <input
                  type="number"
                  min="1"
                  value={backupIntervalHours}
                  onChange={(e) => setBackupIntervalHours(e.target.value)}
                  className="w-full rounded-xl border border-slate-800 bg-[#0f1623] px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
                />
              </div>
              {settings?.last_backup_posted_at && (
                <p className="text-[10px] text-slate-500">
                  Last posted: {new Date(settings.last_backup_posted_at).toLocaleString()}
                </p>
              )}
            </div>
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
