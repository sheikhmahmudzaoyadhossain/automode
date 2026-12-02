import {
  addLog,
  jsonResponse,
  requireAuth,
  sbFetch,
  type Env,
} from './_shared';

interface TriggerEnv extends Env {
  GITHUB_TOKEN?: string;
  GH_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_REF?: string;
}

export const onRequestPost: PagesFunction<TriggerEnv> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as { url?: string; limit?: string | number };
    const targetUrl = (body.url || '').trim();
    const limit = String(body.limit || '10').trim() || '10';
    if (!targetUrl) {
      return jsonResponse({ error: 'url is required' }, 400);
    }

    const ghToken = (context.env.GITHUB_TOKEN || context.env.GH_TOKEN || '').trim();
    const ghRepo = (context.env.GITHUB_REPO || 'sheikhmahmudzaoyadhossain/automode').trim();
    const ghRef = (context.env.GITHUB_REF || 'main').trim();

    if (!ghToken) {
      return jsonResponse(
        { error: 'GITHUB_TOKEN is not configured in Cloudflare Pages environment variables.' },
        400
      );
    }

    await sbFetch(context.env, 'automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify({ fb_photo_scrape_url: targetUrl }),
    });

    const ghRes = await fetch(
      `https://api.github.com/repos/${ghRepo}/actions/workflows/fb-photo-collector.yml/dispatches`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${ghToken}`,
          'User-Agent': 'AutoMode-Cloud-Trigger/1.0',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ref: ghRef,
          inputs: {
            target_url: targetUrl,
            limit,
          },
        }),
      }
    );

    if (!ghRes.ok) {
      const errText = await ghRes.text();
      await sbFetch(context.env, 'automation_settings?id=eq.1', {
        method: 'PATCH',
        body: JSON.stringify({ fb_photo_scrape_url: '' }),
      }).catch(() => undefined);
      return jsonResponse(
        { error: `GitHub Actions dispatch failed (${ghRes.status}): ${errText}` },
        502
      );
    }

    await addLog(
      context.env,
      'SCHEDULER',
      'info',
      `Dispatched GitHub Cloud Photo Collector for ${targetUrl} (limit=${limit}).`
    );

    return jsonResponse({ ok: true, targetUrl, limit });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
