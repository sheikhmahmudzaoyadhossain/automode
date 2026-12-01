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
      stage?: 'all' | 'scrape' | 'upload' | 'link' | 'telegram';
    };
    const stage = body.stage || 'all';

    const UPLOAD_BATCH = 5;
    const TELEGRAM_BATCH = 3;

    const settings = await getSettings(context.env);
    await addLog(context.env, 'SCHEDULER', 'info', `Pipeline run started (stage=${stage}).`);

    const summary = {
      scraped: 0,
      inserted: 0,
      skipped: 0,
      uploaded: 0,
      linksApproved: 0,
      posted: 0,
      remaining_scrape_estimate: 0,
      remaining_upload_pending: 0,
      remaining_telegram_pending: 0,
      has_more_scrape: false,
      has_more_uploads: false,
      has_more_telegram: false,
    };

    const runScrape = stage === 'scrape' || (stage === 'all' && settings.auto_scrape);

    if (runScrape) {
      await sbFetch(context.env, 'automation_settings?id=eq.1', {
        method: 'PATCH',
        body: JSON.stringify({ last_auto_scan_at: new Date().toISOString() }),
      });
      const sources = await sbFetch<AutomationSource[]>(
        context.env,
        'automation_sources?auto_scan=eq.true&order=created_at.asc'
      );
      for (const src of sources) {
        const res = await scrapeSource(
          context.env,
          src,
          settings.skip_duplicates,
          'Manual',
          settings
        );
        summary.scraped += res.scraped;
        summary.inserted += res.inserted;
        summary.skipped += res.skipped;
        if (res.has_more_scrape) summary.has_more_scrape = true;
        summary.remaining_scrape_estimate += res.remaining_scrape_estimate;
      }
    }

    // Keep scrape invocations isolated from upload/telegram to stay strictly under Cloudflare's 50-subrequest limit
    const runUpload =
      stage === 'upload' ||
      (stage === 'all' && !runScrape && settings.auto_upload);
    const runLink =
      stage === 'link' ||
      (stage === 'upload' && settings.auto_link) ||
      (stage === 'all' && !runScrape && settings.auto_link);
    const runTelegram =
      stage === 'telegram' ||
      ((stage === 'upload' || stage === 'link') && settings.auto_telegram) ||
      (stage === 'all' && !runScrape && settings.auto_telegram);

    if (runUpload) {
      const pendingUploads = await sbFetch<AutomationQueueItem[]>(
        context.env,
        `automation_queue?upload_status=eq.pending&order=created_at.asc&limit=${UPLOAD_BATCH}`
      );
      for (const item of pendingUploads) {
        await uploadQueueItem(context.env, item, settings);
        summary.uploaded++;
      }
    }

    if (runLink) {
      const pendingLinks = await sbFetch<AutomationQueueItem[]>(
        context.env,
        'automation_queue?upload_status=eq.uploaded&link_status=eq.pending&order=created_at.asc&limit=50'
      );
      for (const item of pendingLinks) {
        await sbFetch(context.env, `automation_queue?id=eq.${item.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ link_status: 'ready', updated_at: new Date().toISOString() }),
        });
        summary.linksApproved++;
      }
    }

    if (runTelegram) {
      const pendingTelegram = await sbFetch<AutomationQueueItem[]>(
        context.env,
        `automation_queue?upload_status=eq.uploaded&link_status=eq.ready&telegram_status=eq.pending&order=created_at.asc&limit=${TELEGRAM_BATCH}`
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

    const [remUploads, remTg] = await Promise.all([
      sbFetch<{ id: string }[]>(
        context.env,
        'automation_queue?upload_status=eq.pending&select=id'
      ),
      sbFetch<{ id: string }[]>(
        context.env,
        'automation_queue?upload_status=eq.uploaded&link_status=eq.ready&telegram_status=eq.pending&select=id'
      ),
    ]);

    summary.remaining_upload_pending = remUploads.length;
    summary.remaining_telegram_pending = remTg.length;
    summary.has_more_uploads = remUploads.length > 0;
    summary.has_more_telegram = remTg.length > 0;

    return jsonResponse({ ok: true, summary });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
