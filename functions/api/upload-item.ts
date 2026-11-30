import {
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  uploadQueueItem,
  type AutomationQueueItem,
  type Env,
} from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as { queueId?: string };
    if (!body.queueId) return jsonResponse({ error: 'queueId is required' }, 400);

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

    const updated = await uploadQueueItem(context.env, rows[0], settings);
    return jsonResponse({ ok: true, item: updated });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
