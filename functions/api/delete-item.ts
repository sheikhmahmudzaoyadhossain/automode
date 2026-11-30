import { deleteFromR2, extractR2KeyFromPublicUrl } from './_r2';
import {
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type AutomationQueueItem,
  type Env,
} from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as { queueId?: string };
    if (!body.queueId) {
      return jsonResponse({ error: 'queueId is required' }, 400);
    }

    const [rows, settings] = await Promise.all([
      sbFetch<AutomationQueueItem[]>(
        context.env,
        `automation_queue?id=eq.${encodeURIComponent(body.queueId)}&limit=1`
      ),
      getSettings(context.env),
    ]);

    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Queue item not found' }, 404);
    }

    const item = rows[0];
    const r2Key = item.r2_key || extractR2KeyFromPublicUrl(settings, item.thumbnail_url);

    if (r2Key) {
      await deleteFromR2(settings, r2Key);
    }

    await sbFetch(
      context.env,
      `automation_queue?id=eq.${encodeURIComponent(body.queueId)}`,
      { method: 'DELETE' }
    );

    if (item.upload_status !== 'uploaded') {
      await sbFetch(
        context.env,
        `scraped_history?source_post_url=eq.${encodeURIComponent(item.source_post_url)}`,
        { method: 'DELETE' }
      );
    }

    return jsonResponse({ ok: true, deletedR2Key: r2Key || null });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
