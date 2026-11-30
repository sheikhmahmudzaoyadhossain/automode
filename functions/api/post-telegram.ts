import {
  addLog,
  getSettings,
  jsonResponse,
  postQueueItemToTelegram,
  requireAuth,
  sbFetch,
  type AutomationQueueItem,
  type Env,
} from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as {
      queueId?: string;
      testMode?: boolean;
    };

    const settings = await getSettings(context.env);

    if (body.testMode) {
      const uploaded = await sbFetch<AutomationQueueItem[]>(
        context.env,
        'automation_queue?upload_status=eq.uploaded&order=created_at.asc&limit=1'
      );
      if (!uploaded || uploaded.length === 0) {
        return jsonResponse(
          { error: 'No uploaded videos available for a test post yet.' },
          400
        );
      }
      const res = await postQueueItemToTelegram(context.env, uploaded[0], settings);
      await addLog(context.env, 'TELEGRAM', 'info', 'Manual test post triggered from dashboard.');
      return jsonResponse({ ok: true, item: res });
    }

    if (!body.queueId) return jsonResponse({ error: 'queueId is required' }, 400);

    const rows = await sbFetch<AutomationQueueItem[]>(
      context.env,
      `automation_queue?id=eq.${encodeURIComponent(body.queueId)}&limit=1`
    );
    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Queue item not found' }, 404);
    }

    const updated = await postQueueItemToTelegram(context.env, rows[0], settings);
    return jsonResponse({ ok: true, item: updated });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
