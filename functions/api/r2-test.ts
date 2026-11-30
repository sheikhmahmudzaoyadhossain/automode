import { listR2Stats, type R2Config } from './_r2';
import { getSettings, jsonResponse, requireAuth, type Env } from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) {
      return jsonResponse(
        { ok: false, error: 'Session unauthorized. Please refresh or sign in again.' },
        401
      );
    }

    const body = (await context.request.json().catch(() => ({}))) as Partial<R2Config>;
    const settings = await getSettings(context.env);

    const cfg: R2Config = {
      r2_enabled: body.r2_enabled ?? settings.r2_enabled,
      r2_endpoint: body.r2_endpoint ?? settings.r2_endpoint,
      r2_bucket_name: body.r2_bucket_name ?? settings.r2_bucket_name,
      r2_access_key_id: body.r2_access_key_id ?? settings.r2_access_key_id,
      r2_secret_access_key: body.r2_secret_access_key ?? settings.r2_secret_access_key,
      r2_public_url: body.r2_public_url ?? settings.r2_public_url,
    };

    const stats = await listR2Stats(cfg);
    return jsonResponse({ ok: true, connected: true, ...stats });
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
};
