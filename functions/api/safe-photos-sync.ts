import { AwsClient } from 'aws4fetch';
import { isR2Configured } from './_r2';
import {
  addLog,
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type Env,
} from './_shared';

interface SafePhotoSyncRow {
  id: string;
  filename: string;
  r2_key: string;
  r2_url: string;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const settings = await getSettings(context.env);
    let pruned = 0;

    // Reconcile Supabase safe_photos_sync against actual objects in Cloudflare R2
    if (isR2Configured(settings)) {
      const client = new AwsClient({
        accessKeyId: settings.r2_access_key_id.trim(),
        secretAccessKey: settings.r2_secret_access_key.trim(),
        service: 's3',
        region: 'auto',
      });
      const endpoint = settings.r2_endpoint.trim().replace(/\/+$/, '');
      const bucket = settings.r2_bucket_name.trim().replace(/^\/+|\/+$/g, '');
      const listUrl = `${endpoint}/${bucket}?list-type=2&prefix=safe-photos-sync%2F&max-keys=1000`;

      const r2Res = await client.fetch(listUrl, { method: 'GET' });
      if (r2Res.ok) {
        const xml = await r2Res.text();
        const r2Keys = new Set(
          [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1])
        );
        const rows =
          (await sbFetch<SafePhotoSyncRow[]>(
            context.env,
            'safe_photos_sync?select=id,filename,r2_key,r2_url'
          )) || [];

        for (const row of rows) {
          if (row.r2_key && !r2Keys.has(row.r2_key)) {
            await sbFetch(
              context.env,
              `safe_photos_sync?id=eq.${encodeURIComponent(row.id)}`,
              { method: 'DELETE' }
            );
            pruned++;
          }
        }
      }
    }

    // Signal any running local PC watcher to sync safe_photos/ <-> R2 immediately
    await sbFetch(context.env, 'automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify({ safe_photos_sync_requested: true }),
    }).catch(() => undefined);

    const latestRows =
      (await sbFetch<SafePhotoSyncRow[]>(
        context.env,
        'safe_photos_sync?select=id,filename&order=filename.asc'
      )) || [];

    await addLog(
      context.env,
      'SCHEDULER',
      'success',
      `Safe Photos sync complete: ${latestRows.length} photo(s) in R2/Supabase${pruned > 0 ? ` (${pruned} stale removed)` : ''}.`
    );

    return jsonResponse({
      ok: true,
      count: latestRows.length,
      pruned,
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
