import {
  addLog,
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type Env,
} from './_shared';

type TriggerPlatform = 'facebook' | 'instagram' | 'both';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as {
      platform?: string;
      source_key?: string;
    };
    const rawPlatform = (body.platform || 'both').trim().toLowerCase();
    const platform: TriggerPlatform =
      rawPlatform === 'instagram' || rawPlatform === 'facebook' || rawPlatform === 'both'
        ? rawPlatform
        : 'both';
    const sourceKey = (body.source_key || '').trim();

    const settings = (await getSettings(context.env)) as unknown as {
      worker_heartbeat_at?: string | null;
    } | null;

    const hbMs = settings?.worker_heartbeat_at
      ? new Date(settings.worker_heartbeat_at).getTime()
      : 0;
    const workerOnline = Boolean(hbMs && Date.now() - hbMs < 90_000);

    const patch: Record<string, string> = {
      manual_reel_trigger: platform,
    };
    if (sourceKey) {
      patch.manual_reel_source_key = sourceKey;
    } else {
      patch.manual_reel_source_key = '';
    }

    try {
      await sbFetch(context.env, 'automation_settings?id=eq.1', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
    } catch {
      // Fallback if manual_reel_source_key column hasn't been added yet
      await sbFetch(context.env, 'automation_settings?id=eq.1', {
        method: 'PATCH',
        body: JSON.stringify({ manual_reel_trigger: platform }),
      });
    }

    const label =
      platform === 'both'
        ? 'Facebook + Instagram'
        : platform === 'instagram'
        ? 'Instagram'
        : 'Facebook';

    const targetNote = sourceKey ? ` for ${sourceKey}` : ' (next photo pair)';
    await addLog(
      context.env,
      'SCHEDULER',
      workerOnline ? 'info' : 'warn',
      workerOnline
        ? `Manual Reel Post queued for ${label}${targetNote} — active PC worker is online and publishing now.`
        : `Manual Reel Post queued for ${label}${targetNote}, but PC worker heartbeat is offline (start worker/fb_daemon.py).`
    );

    return jsonResponse({
      ok: true,
      platform,
      sourceKey: sourceKey || null,
      queuedForWorker: true,
      workerOnline,
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
