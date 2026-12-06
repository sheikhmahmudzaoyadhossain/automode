import {
  addLog,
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
      'info',
      `Manual Reel Post queued for ${label} — active worker will pick the next photo pair & publish immediately.`
    );

    return jsonResponse({
      ok: true,
      platform,
      queuedForWorker: true,
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
