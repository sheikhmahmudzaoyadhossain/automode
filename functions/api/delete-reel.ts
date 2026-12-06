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

    const body = (await context.request.json()) as {
      source_key?: string;
      fb_history_id?: string | null;
      ig_history_id?: string | null;
      fb_reel_url?: string | null;
      ig_reel_url?: string | null;
    };

    const sourceKey = (body.source_key || '').trim();
    const fbHistoryId = body.fb_history_id || null;
    const igHistoryId = body.ig_history_id || null;
    const fbReelUrl = (body.fb_reel_url || '').trim() || null;
    const igReelUrl = (body.ig_reel_url || '').trim() || null;

    if (!sourceKey && !fbHistoryId && !igHistoryId) {
      return jsonResponse({ error: 'Missing reel identifier.' }, 400);
    }

    // If neither live URL exists (e.g. failed/unposted row), remove directly from Supabase
    if (!fbReelUrl && !igReelUrl) {
      if (fbHistoryId) {
        await sbFetch(context.env, `fb_reels_history?id=eq.${fbHistoryId}`, {
          method: 'DELETE',
        });
      }
      if (igHistoryId) {
        await sbFetch(context.env, `ig_reels_history?id=eq.${igHistoryId}`, {
          method: 'DELETE',
        });
      }
      await addLog(
        context.env,
        'SCHEDULER',
        'info',
        `Deleted unposted/failed Reel record (${sourceKey || fbHistoryId || igHistoryId}).`
      );
      return jsonResponse({ ok: true, mode: 'immediate' });
    }

    const settings = (await getSettings(context.env)) as unknown as {
      worker_heartbeat_at?: string | null;
    } | null;
    const hbMs = settings?.worker_heartbeat_at
      ? new Date(settings.worker_heartbeat_at).getTime()
      : 0;
    const workerOnline = Boolean(hbMs && Date.now() - hbMs < 90_000);

    const inserted = await sbFetch(context.env, 'reel_delete_queue', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        history_id: fbHistoryId || igHistoryId || crypto.randomUUID(),
        source_key: sourceKey || fbHistoryId || igHistoryId || 'unknown',
        fb_history_id: fbHistoryId,
        ig_history_id: igHistoryId,
        fb_reel_url: fbReelUrl,
        ig_reel_url: igReelUrl,
        status: 'pending',
      }),
    });

    await addLog(
      context.env,
      'SCHEDULER',
      workerOnline ? 'info' : 'warn',
      workerOnline
        ? `Queued live Reel deletion (${sourceKey}) — worker will delete from ${[
            fbReelUrl ? 'Facebook' : '',
            igReelUrl ? 'Instagram' : '',
          ]
            .filter(Boolean)
            .join(' & ')}.`
        : `Queued live Reel deletion (${sourceKey}), waiting for PC worker (worker/fb_daemon.py) to come online.`
    );

    return jsonResponse({
      ok: true,
      mode: 'queued',
      workerOnline,
      deleteJob: Array.isArray(inserted) ? inserted[0] : inserted,
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
