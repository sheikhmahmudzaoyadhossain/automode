import { deleteFromR2 } from './_r2';
import {
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type Env,
} from './_shared';

interface SafePhotoSyncRow {
  id: string;
  filename: string;
  r2_key: string;
  r2_url: string;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as { id?: string; filename?: string };
    if (!body.id && !body.filename) {
      return jsonResponse({ error: 'id or filename is required' }, 400);
    }

    const filter = body.id
      ? `id=eq.${encodeURIComponent(body.id)}`
      : `filename=eq.${encodeURIComponent(body.filename || '')}`;

    const [rows, settings] = await Promise.all([
      sbFetch<SafePhotoSyncRow[]>(context.env, `safe_photos_sync?${filter}&limit=1`),
      getSettings(context.env),
    ]);

    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Synced photo not found' }, 404);
    }

    const item = rows[0];
    if (item.r2_key) {
      await deleteFromR2(settings, item.r2_key);
    }

    await sbFetch(context.env, `safe_photos_sync?id=eq.${encodeURIComponent(item.id)}`, {
      method: 'DELETE',
    });

    return jsonResponse({ ok: true, deletedId: item.id, deletedFilename: item.filename });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
