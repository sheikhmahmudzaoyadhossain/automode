import { useState, type FormEvent } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  HardDrive,
  RefreshCw,
  Save,
  XCircle,
} from 'lucide-react';
import { callApi } from '../lib/supabase';
import type { AutomationSettings } from '../types/automation';

interface R2StorageViewProps {
  settings: AutomationSettings | null;
  onSaveR2: (patch: Partial<AutomationSettings>) => Promise<void>;
  onRefreshAll: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function R2StorageView({
  settings,
  onSaveR2,
  onRefreshAll,
}: R2StorageViewProps) {
  const [enabled, setEnabled] = useState(settings?.r2_enabled ?? false);
  const [endpoint, setEndpoint] = useState(settings?.r2_endpoint ?? '');
  const [bucketName, setBucketName] = useState(settings?.r2_bucket_name ?? '');
  const [accessKeyId, setAccessKeyId] = useState(settings?.r2_access_key_id ?? '');
  const [secretKey, setSecretKey] = useState(settings?.r2_secret_access_key ?? '');
  const [publicUrl, setPublicUrl] = useState(settings?.r2_public_url ?? '');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [migrating, setMigrating] = useState(false);

  const [connStatus, setConnStatus] = useState<'idle' | 'connected' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [stats, setStats] = useState<{ objectCount: number; totalBytes: number } | null>(null);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveR2({
        r2_enabled: enabled,
        r2_endpoint: endpoint.trim().replace(/\/+$/, ''),
        r2_bucket_name: bucketName.trim(),
        r2_access_key_id: accessKeyId.trim(),
        r2_secret_access_key: secretKey.trim(),
        r2_public_url: publicUrl.trim().replace(/\/+$/, ''),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setConnStatus('idle');
    setStatusMessage(null);
    try {
      const res = await callApi<{
        ok: boolean;
        connected: boolean;
        objectCount: number;
        totalBytes: number;
      }>('/api/r2-test', {
        r2_enabled: enabled,
        r2_endpoint: endpoint.trim(),
        r2_bucket_name: bucketName.trim(),
        r2_access_key_id: accessKeyId.trim(),
        r2_secret_access_key: secretKey.trim(),
        r2_public_url: publicUrl.trim(),
      });
      setConnStatus('connected');
      setStats({ objectCount: res.objectCount, totalBytes: res.totalBytes });
      setStatusMessage(
        `Connected — ${res.objectCount} objects (${formatBytes(res.totalBytes)} used)`
      );
    } catch (err) {
      setConnStatus('error');
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleMigrate = async () => {
    setMigrating(true);
    setStatusMessage(null);
    try {
      const res = await callApi<{
        ok: boolean;
        migratedCount: number;
        failedCount: number;
      }>('/api/r2-migrate', {});
      await onRefreshAll();
      setStatusMessage(
        `Migration finished: ${res.migratedCount} media item(s) moved to R2, ${res.failedCount} failed.`
      );
    } catch (err) {
      setConnStatus('error');
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setMigrating(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-slate-800/80 bg-[#0f1623] p-4 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Cloudflare R2 Storage</h2>
              <p className="text-xs text-slate-400">
                Automatically mirror thumbnails &amp; branding to your R2 bucket.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {connStatus === 'connected' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Connected
              </span>
            )}
            {connStatus === 'error' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-bold text-rose-300">
                <XCircle className="h-3.5 w-3.5" />
                Error
              </span>
            )}
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-700 bg-[#090d16] px-3 py-1.5 text-xs font-bold text-slate-200">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              {enabled ? 'R2 Enabled' : 'R2 Disabled'}
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              R2 S3 Endpoint URL
            </label>
            <input
              type="url"
              required
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://<account_id>.r2.cloudflarestorage.com"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              R2 Bucket Name
            </label>
            <input
              type="text"
              required
              value={bucketName}
              onChange={(e) => setBucketName(e.target.value)}
              placeholder="dekhbi-naki-media"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              R2 Access Key ID
            </label>
            <input
              type="text"
              required
              value={accessKeyId}
              onChange={(e) => setAccessKeyId(e.target.value)}
              placeholder="Access Key ID"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              R2 Secret Access Key
            </label>
            <input
              type="password"
              required
              value={secretKey}
              onChange={(e) => setSecretKey(e.target.value)}
              placeholder="••••••••••••••••"
              className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-300">
            R2 Public URL (r2.dev or Custom Domain)
          </label>
          <input
            type="url"
            required
            value={publicUrl}
            onChange={(e) => setPublicUrl(e.target.value)}
            placeholder="https://pub-xxxx.r2.dev"
            className="w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
          />
        </div>

        {statusMessage && (
          <div
            className={`rounded-xl border px-3 py-2.5 text-xs ${
              connStatus === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
            }`}
          >
            {statusMessage}
          </div>
        )}

        {stats && (
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-800 bg-[#090d16] p-4 text-xs">
            <div>
              <div className="text-slate-400">Total Objects</div>
              <div className="mt-1 text-lg font-bold text-white">{stats.objectCount}</div>
            </div>
            <div>
              <div className="text-slate-400">Storage Used</div>
              <div className="mt-1 text-lg font-bold text-white">
                {formatBytes(stats.totalBytes)}
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2.5 pt-1 sm:flex-row sm:flex-wrap sm:items-center">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto sm:py-2"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Configuration'}
          </button>

          <button
            type="button"
            disabled={testing}
            onClick={handleTest}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50 sm:w-auto sm:py-2"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />
            {testing ? 'Testing...' : 'Test R2 Connection'}
          </button>

          <button
            type="button"
            disabled={migrating}
            onClick={handleMigrate}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50 sm:w-auto sm:py-2"
          >
            <ArrowRightLeft className="h-3.5 w-3.5" />
            {migrating ? 'Migrating...' : 'Migrate Existing Media to R2'}
          </button>
        </div>
      </form>
    </div>
  );
}
