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
    };
    const rawPlatform = (body.platform || 'facebook').trim().toLowerCase();
    const platform: TriggerPlatform =
      rawPlatform === 'instagram' || rawPlatform === 'both'
        ? rawPlatform
        : 'facebook';

    const settings = (await getSettings(context.env)) as unknown as {
      worker_heartbeat_at?: string | null;
    } | null;

    const hbMs = settings?.worker_heartbeat_at
      ? new Date(settings.worker_heartbeat_at).getTime()
      : 0;
    const workerOnline = Boolean(hbMs && Date.now() - hbMs < 90_000);

    await sbFetch(context.env, 'automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify({ manual_reel_trigger: platform }),
    });

    const label =
      platform === 'both'
        ? 'Facebook + Instagram'
        : platform === 'instagram'
        ? 'Instagram'
        : 'Facebook';

    await addLog(
      context.env,
      'SCHEDULER',
      workerOnline ? 'info' : 'warn',
      workerOnline
        ? `Manual Reel Post queued for ${label} — active PC worker is online and picking up the next photo pair now.`
        : `Manual Reel Post queued for ${label}, but PC worker heartbeat is offline (start worker/fb_daemon.py on your PC).`
    );

    return jsonResponse({
      ok: true,
      platform,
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
