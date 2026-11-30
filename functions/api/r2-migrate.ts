import { isR2Configured, mirrorUrlToR2 } from './_r2';
import {
  addLog,
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type AutomationQueueItem,
  type Env,
} from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const settings = await getSettings(context.env);
    if (!isR2Configured(settings)) {
      return jsonResponse({ error: 'Configure and save R2 credentials first.' }, 400);
    }

    const r2Cfg = { ...settings, r2_enabled: true };
    const items = await sbFetch<AutomationQueueItem[]>(
      context.env,
      'automation_queue?order=created_at.asc'
    );

    let migratedCount = 0;
    let failedCount = 0;

    for (const item of items) {
      if (item.r2_key && item.thumbnail_url.startsWith(settings.r2_public_url.replace(/\/+$/, ''))) {
        continue;
      }
      try {
        const res = await mirrorUrlToR2(r2Cfg, item.thumbnail_url, 'thumbnails');
        if (res) {
          await sbFetch(context.env, `automation_queue?id=eq.${item.id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              thumbnail_url: res.publicUrl,
              r2_key: res.r2Key,
              updated_at: new Date().toISOString(),
            }),
          });
          migratedCount++;
        }
      } catch {
        failedCount++;
      }
    }

    if (
      settings.site_logo_url &&
      !settings.site_logo_url.startsWith(settings.r2_public_url.replace(/\/+$/, ''))
    ) {
      try {
        const logoRes = await mirrorUrlToR2(r2Cfg, settings.site_logo_url, 'branding');
        if (logoRes) {
          await sbFetch(context.env, 'automation_settings?id=eq.1', {
            method: 'PATCH',
            body: JSON.stringify({
              site_logo_url: logoRes.publicUrl,
              updated_at: new Date().toISOString(),
            }),
          });
          migratedCount++;
        }
      } catch {
        failedCount++;
      }
    }

    await addLog(
      context.env,
      'SCHEDULER',
      failedCount > 0 ? 'warn' : 'success',
      `R2 Migration complete: ${migratedCount} migrated, ${failedCount} failed.`
    );

    return jsonResponse({ ok: true, migratedCount, failedCount });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
