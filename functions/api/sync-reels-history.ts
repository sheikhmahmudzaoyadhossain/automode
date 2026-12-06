import {
  addLog,
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type Env,
} from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const settings = (await getSettings(context.env)) as unknown as {
      worker_heartbeat_at?: string | null;
    } | null;

    const hbMs = settings?.worker_heartbeat_at
      ? new Date(settings.worker_heartbeat_at).getTime()
      : 0;
    const workerOnline = Boolean(hbMs && Date.now() - hbMs < 90_000);

    await sbFetch(context.env, 'automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify({ reels_history_sync_requested: true }),
    });

    await addLog(
      context.env,
      'SCHEDULER',
      workerOnline ? 'info' : 'warn',
      workerOnline
        ? 'Reels History Sync started — checking live Facebook & Instagram Reels...'
        : 'Reels History Sync queued, waiting for PC worker (worker/fb_daemon.py) to come online.'
    );

    return jsonResponse({
      ok: true,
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
