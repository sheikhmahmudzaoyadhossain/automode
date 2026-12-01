import { deleteFromR2 } from './_r2';
import {
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type Env,
} from './_shared';

interface FbCollectedPhotoRow {
  id: string;
  r2_key: string;
  r2_url: string;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as { photoId?: string; clearAll?: boolean };
    if (body.clearAll) {
      const [allPhotos, settings] = await Promise.all([
        sbFetch<FbCollectedPhotoRow[]>(
          context.env,
          'fb_collected_photos?select=id,r2_key,r2_url'
        ),
        getSettings(context.env),
      ]);
      const items = allPhotos || [];
      await Promise.all(
        items.map((p) => (p.r2_key ? deleteFromR2(settings, p.r2_key).catch(() => undefined) : Promise.resolve()))
      );
      await sbFetch(
        context.env,
        'fb_collected_photos?id=neq.00000000-0000-0000-0000-000000000000',
        { method: 'DELETE' }
      );
      return jsonResponse({ ok: true, clearedCount: items.length });
    }

    if (!body.photoId) {
      return jsonResponse({ error: 'photoId or clearAll is required' }, 400);
    }

    const [rows, settings] = await Promise.all([
      sbFetch<FbCollectedPhotoRow[]>(
        context.env,
        `fb_collected_photos?id=eq.${encodeURIComponent(body.photoId)}&limit=1`
      ),
      getSettings(context.env),
    ]);

    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Photo not found' }, 404);
    }

    const photo = rows[0];
    if (photo.r2_key) {
      await deleteFromR2(settings, photo.r2_key);
    }

    await sbFetch(
      context.env,
      `fb_collected_photos?id=eq.${encodeURIComponent(body.photoId)}`,
      { method: 'DELETE' }
    );

    return jsonResponse({ ok: true, deletedR2Key: photo.r2_key || null });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
