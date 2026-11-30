import { deleteFromR2, extractR2KeyFromPublicUrl, isR2Configured, mirrorUrlToR2 } from './_r2';
import { getSettings, jsonResponse, requireAuth, type Env } from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as {
      dataUrl?: string;
      folder?: string;
      oldUrl?: string;
    };

    if (!body.dataUrl) {
      return jsonResponse({ error: 'dataUrl is required' }, 400);
    }

    const settings = await getSettings(context.env);
    if (!settings.r2_enabled || !isR2Configured(settings)) {
      return jsonResponse({ error: 'R2 Storage is not enabled or configured.' }, 400);
    }

    const uploaded = await mirrorUrlToR2(settings, body.dataUrl, body.folder || 'branding');
    if (!uploaded) {
      return jsonResponse({ error: 'Failed to upload to R2.' }, 400);
    }

    if (body.oldUrl) {
      const oldKey = extractR2KeyFromPublicUrl(settings, body.oldUrl);
      if (oldKey && oldKey !== uploaded.r2Key) {
        await deleteFromR2(settings, oldKey).catch(() => {});
      }
    }

    return jsonResponse({ ok: true, ...uploaded });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
