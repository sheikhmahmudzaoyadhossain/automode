import {
  addLog,
  getSettings,
  jsonResponse,
  postQueueItemToTelegram,
  requireAuth,
  sbFetch,
  scrapeSource,
  uploadQueueItem,
  type AutomationQueueItem,
  type AutomationSource,
  type Env,
} from './_shared';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json().catch(() => ({}))) as {
      stage?: 'all' | 'scrape' | 'upload' | 'telegram';
      batchLimit?: number;
    };
    const stage = body.stage || 'all';
    const batchLimit = Math.min(Math.max(body.batchLimit ?? 10, 1), 25);

    const settings = await getSettings(context.env);
    await addLog(context.env, 'SCHEDULER', 'info', `Manual pipeline run started (stage=${stage}).`);

    const summary = {
      scraped: 0,
      inserted: 0,
      skipped: 0,
      uploaded: 0,
      posted: 0,
    };

    if (stage === 'all' || stage === 'scrape') {
      const sources = await sbFetch<AutomationSource[]>(
        context.env,
        'automation_sources?auto_scan=eq.true&order=created_at.asc'
      );
      for (const src of sources) {
        const res = await scrapeSource(context.env, src, settings.skip_duplicates);
        summary.scraped += res.scraped;
        summary.inserted += res.inserted;
        summary.skipped += res.skipped;
      }
    }

    if (stage === 'all' || stage === 'upload') {
      const pendingUploads = await sbFetch<AutomationQueueItem[]>(
        context.env,
        `automation_queue?upload_status=eq.pending&order=created_at.asc&limit=${batchLimit}`
      );
      for (const item of pendingUploads) {
        await uploadQueueItem(context.env, item);
        summary.uploaded++;
      }
    }

    if (stage === 'all' || stage === 'telegram') {
      const pendingTelegram = await sbFetch<AutomationQueueItem[]>(
        context.env,
        `automation_queue?upload_status=eq.uploaded&telegram_status=eq.pending&order=created_at.asc&limit=${batchLimit}`
      );
      for (let i = 0; i < pendingTelegram.length; i++) {
        await postQueueItemToTelegram(context.env, pendingTelegram[i], settings);
        summary.posted++;
        if (i < pendingTelegram.length - 1) {
          const delayMs = Math.max(Number(settings.telegram_delay_seconds) || 3.5, 1) * 1000;
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    }

    return jsonResponse({ ok: true, summary });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
