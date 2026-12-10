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
    const r2Key = item.r2_key || extractR2KeyFromPublicUrl(settings, item.thumbnail_url);

    if (r2Key) {
      try {
        await deleteFromR2(settings, r2Key);
      } catch {
        // Non-fatal
      }
    }

    // 1. Delete from destination website (Dekhbi Naki Supabase videos + sub_videos)
    let websiteDeleted = false;
    let websiteNote = 'not uploaded';
    if (
      item.destination_video_id &&
      settings.dest_supabase_url?.trim() &&
      settings.dest_supabase_service_key?.trim()
    ) {
      try {
        const vidId = encodeURIComponent(item.destination_video_id);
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
