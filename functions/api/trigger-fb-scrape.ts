import {
  addLog,
  getSettings,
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

    const body = (await context.request.json()) as {
      url?: string;
      urls?: string[];
      limit?: string | number;
    };
    const limit = String(body.limit || '10').trim() || '10';

    let targetUrls: string[] = [];
    if (Array.isArray(body.urls) && body.urls.length > 0) {
      targetUrls = body.urls.map((u) => String(u).trim()).filter(Boolean);
    } else if (body.url?.trim()) {
      targetUrls = [body.url.trim()];
    } else {
      const settings = (await getSettings(context.env)) as unknown as {
        fb_photo_sources?: string[];
      };
      if (Array.isArray(settings?.fb_photo_sources)) {
        targetUrls = settings.fb_photo_sources.map((u) => String(u).trim()).filter(Boolean);
      }
    }

    if (targetUrls.length === 0) {
      return jsonResponse({ error: 'Add at least one Facebook Page URL first.' }, 400);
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

    const joined = targetUrls.join(',');
    await sbFetch(context.env, 'automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify({ fb_photo_scrape_url: joined }),
    });

    const ghRes = await fetch(
      `https://api.github.com/repos/${ghRepo}/actions/workflows/gemini-safe-photos.yml/dispatches`,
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
            target_urls: joined,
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
      `Dispatched Collect & Send (Gemini 2-Version Cloud) for ${targetUrls.length} source(s) (limit=${limit}).`
    );

    return jsonResponse({ ok: true, targetUrls, limit });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
