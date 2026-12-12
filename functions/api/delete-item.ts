import { deleteFromR2, extractR2KeyFromPublicUrl } from './_r2';
import {
  addLog,
  destSbFetch,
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
    const r2Keys = new Set<string>();
    const addR2Url = (url: string | null | undefined) => {
      const k = extractR2KeyFromPublicUrl(settings, (url || '').trim());
      if (k) r2Keys.add(k);
    };

    if (item.r2_key?.trim()) {
      r2Keys.add(item.r2_key.trim());
    }
    addR2Url(item.thumbnail_url);
    if (Array.isArray(item.video_parts)) {
      for (const partUrl of item.video_parts) {
        if (typeof partUrl === 'string') addR2Url(partUrl);
      }
    }

    // 1. Collect destination R2 media URLs and delete from destination website (Dekhbi Naki Supabase)
    let websiteDeleted = false;
    let websiteNote = 'not uploaded';
    if (
      item.destination_video_id &&
      settings.dest_supabase_url?.trim() &&
      settings.dest_supabase_service_key?.trim()
    ) {
      try {
        const vidId = encodeURIComponent(item.destination_video_id);
        const [destVideos, destSubs] = await Promise.all([
          destSbFetch<Array<{ thumbnail_url?: string | null }>>(
            settings,
            `videos?id=eq.${vidId}&select=thumbnail_url`
          ).catch(() => []),
          destSbFetch<Array<{ video_url?: string | null; thumbnail_url?: string | null }>>(
            settings,
            `sub_videos?video_id=eq.${vidId}&select=video_url,thumbnail_url`
          ).catch(() => []),
        ]);

        for (const dv of destVideos || []) addR2Url(dv.thumbnail_url);
        for (const ds of destSubs || []) {
          addR2Url(ds.video_url);
          addR2Url(ds.thumbnail_url);
        }

        await destSbFetch(settings, `sub_videos?video_id=eq.${vidId}`, { method: 'DELETE' });
        await destSbFetch(settings, `videos?id=eq.${vidId}`, { method: 'DELETE' });
        websiteDeleted = true;
        websiteNote = `deleted video ${item.destination_video_id}`;
      } catch (webErr) {
        websiteNote = `website delete warning: ${
          webErr instanceof Error ? webErr.message : String(webErr)
        }`;
      }
    }

    // Delete all collected R2 objects (cover thumbnail + all video/image parts)
    const keysArray = Array.from(r2Keys);
    if (keysArray.length > 0) {
      await Promise.allSettled(keysArray.map((k) => deleteFromR2(settings, k)));
    }
    const r2Key = keysArray[0] || '';

    // 2. Delete from Telegram channel via Bot API
    let telegramDeleted = false;
    let telegramNote = 'no telegram_message_id recorded';
    const botToken = (settings.telegram_bot_token || context.env.TELEGRAM_BOT_TOKEN || '').trim();
    const chatId = (settings.telegram_chat_id || context.env.TELEGRAM_CHAT_ID || '@dekhbinaki').trim();
    if (item.telegram_message_id && botToken) {
      try {
        const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/deleteMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            message_id: Number(item.telegram_message_id),
          }),
        });
        const tgData = (await tgRes.json()) as { ok: boolean; description?: string };
        if (tgData.ok) {
          telegramDeleted = true;
          telegramNote = `deleted msg #${item.telegram_message_id}`;
        } else {
          telegramNote = `TG delete skipped: ${tgData.description || `HTTP ${tgRes.status}`}`;
        }
      } catch (tgErr) {
        telegramNote = `TG delete error: ${tgErr instanceof Error ? tgErr.message : String(tgErr)}`;
      }
    }

    // 3. Delete from automation_queue
    await sbFetch(
      context.env,
      `automation_queue?id=eq.${encodeURIComponent(body.queueId)}`,
      { method: 'DELETE' }
    );

    // 4. Unconditionally remove from scraped_history so deleted videos can re-appear on Scan Now
    if (item.source_post_url) {
      await sbFetch(
        context.env,
        `scraped_history?source_post_url=eq.${encodeURIComponent(item.source_post_url)}`,
        { method: 'DELETE' }
      );
    }

    await addLog(
      context.env,
      'SCHEDULER',
      'info',
      `Deleted "${item.title}" — Website: ${websiteNote} | Telegram: ${telegramNote} (re-scan enabled).`
    );

    return jsonResponse({
      ok: true,
      deletedR2Key: r2Key || null,
      websiteDeleted,
      telegramDeleted,
      websiteNote,
      telegramNote,
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
