import {
  addLog,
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
      ig_sync_name?: string;
      ig_sync_username?: string;
      ig_sync_dp_url?: string;
    };

    const patch = {
      ig_sync_name: (body.ig_sync_name || '').trim(),
      ig_sync_username: (body.ig_sync_username || '').trim(),
      ig_sync_dp_url: (body.ig_sync_dp_url || '').trim(),
      ig_profile_sync_requested: true,
    };

    await sbFetch(context.env, 'automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });

    await addLog(
      context.env,
      'SCHEDULER',
      'info',
      'Instagram profile sync (Name, Username & DP from Facebook) queued for active PC worker.'
    );

    return jsonResponse({
      ok: true,
      queuedForWorker: true,
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
