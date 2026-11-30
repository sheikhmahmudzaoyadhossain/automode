import { getSettings, jsonResponse, requireAuth, type Env } from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json().catch(() => ({}))) as {
      dest_supabase_url?: string;
      dest_supabase_service_key?: string;
    };

    const settings = await getSettings(context.env);
    const destUrl = (body.dest_supabase_url || settings.dest_supabase_url || '')
      .trim()
      .replace(/\/+$/, '');
    const destKey = (
      body.dest_supabase_service_key ||
      settings.dest_supabase_service_key ||
      ''
    ).trim();

    if (!destUrl || !destKey) {
      return jsonResponse(
        { ok: false, error: 'Destination Supabase URL and Service Role Key are required.' },
        400
      );
    }

    const res = await fetch(`${destUrl}/rest/v1/videos?select=id&limit=1`, {
      headers: {
        apikey: destKey,
        Authorization: `Bearer ${destKey}`,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      const text = await res.text();
      return jsonResponse(
        { ok: false, error: `HTTP ${res.status}: ${text}` },
        400
      );
    }

    return jsonResponse({ ok: true, connected: true });
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
