import {
  addLog,
  destSbFetch,
  getConfig,
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type AutomationQueueItem,
  type Env,
} from './_shared';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as {
      queueId?: string;
      title?: string;
      thumbnailUrl?: string;
      r2Key?: string | null;
    };

    const queueId = (body.queueId || '').trim();
    const nextTitle = (body.title || '').trim();
    const nextThumb = (body.thumbnailUrl || '').trim();

    if (!queueId) return jsonResponse({ error: 'queueId is required' }, 400);
    if (!nextTitle) return jsonResponse({ error: 'title is required' }, 400);
    if (!nextThumb) return jsonResponse({ error: 'thumbnailUrl is required' }, 400);

    const [rows, settings] = await Promise.all([
      sbFetch<AutomationQueueItem[]>(
        context.env,
        `automation_queue?id=eq.${encodeURIComponent(queueId)}&limit=1`
      ),
      getSettings(context.env),
    ]);

    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Queue item not found' }, 404);
    }

    const item = rows[0];
    const { telegramBotToken, telegramChatId } = getConfig(context.env);

    // 1. Update automation_queue
    const queuePatch: Record<string, unknown> = {
      title: nextTitle,
      thumbnail_url: nextThumb,
      updated_at: new Date().toISOString(),
    };
    if (body.r2Key !== undefined) {
      queuePatch.r2_key = body.r2Key;
    }

    const [updatedQueue] = await sbFetch<AutomationQueueItem[]>(
      context.env,
      `automation_queue?id=eq.${encodeURIComponent(queueId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(queuePatch),
      }
    );

    // 2. Update destination website (videos + matching sub_videos thumbnail if any)
    let websiteSynced = false;
    let websiteError: string | null = null;
    if (item.destination_video_id && settings.dest_supabase_url && settings.dest_supabase_service_key) {
      try {
        await destSbFetch(settings, `videos?id=eq.${encodeURIComponent(item.destination_video_id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: nextTitle,
            thumbnail_url: nextThumb,
          }),
        });
        if (item.thumbnail_url && item.thumbnail_url !== nextThumb) {
          try {
            await destSbFetch(
              settings,
              `sub_videos?video_id=eq.${encodeURIComponent(item.destination_video_id)}&thumbnail_url=eq.${encodeURIComponent(item.thumbnail_url)}`,
              {
                method: 'PATCH',
                body: JSON.stringify({ thumbnail_url: nextThumb }),
              }
            );
          } catch {
            // Optional sub_videos thumbnail update
          }
        }
        websiteSynced = true;
      } catch (err) {
        websiteError = err instanceof Error ? err.message : String(err);
      }
    }

    // 3. Edit already-posted Telegram message in-place
    let telegramSynced = false;
    let telegramError: string | null = null;
    const msgIdStr = (item.telegram_message_id || '').trim();
    const botToken = (settings.telegram_bot_token || telegramBotToken || '').trim();
    const chatId = (settings.telegram_chat_id || telegramChatId || '@dekhbinaki').trim();

    if (
      msgIdStr &&
      !msgIdStr.startsWith('claiming:') &&
      /^\d+$/.test(msgIdStr) &&
      botToken &&
      chatId &&
      item.destination_url
    ) {
      const thumbHttps = nextThumb.startsWith('http://')
        ? `https://${nextThumb.slice('http://'.length)}`
        : nextThumb;
      const htmlText = `<blockquote><tg-spoiler>${escapeHtml(item.destination_url)}</tg-spoiler></blockquote>`;

      try {
        const editRes = await fetch(`https://api.telegram.org/bot${botToken}/editMessageText`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            message_id: Number(msgIdStr),
            parse_mode: 'HTML',
            text: htmlText,
            ...(thumbHttps.startsWith('https://')
              ? {
                  link_preview_options: {
                    is_disabled: false,
                    url: thumbHttps,
                    prefer_large_media: true,
                    show_above_text: false,
                  },
                }
              : {}),
          }),
        });
        const editData = (await editRes.json()) as { ok: boolean; description?: string };

        if (editData.ok || (editData.description || '').toLowerCase().includes('message is not modified')) {
          telegramSynced = true;
        } else if ((editData.description || '').toLowerCase().includes('no text in the message')) {
          // Fallback for sendPhoto posts
          const mediaRes = await fetch(`https://api.telegram.org/bot${botToken}/editMessageMedia`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              message_id: Number(msgIdStr),
              media: {
                type: 'photo',
                media: thumbHttps,
                caption: htmlText,
                parse_mode: 'HTML',
              },
            }),
          });
          const mediaData = (await mediaRes.json()) as { ok: boolean; description?: string };
          if (mediaData.ok || (mediaData.description || '').toLowerCase().includes('message is not modified')) {
            telegramSynced = true;
          } else {
            telegramError = mediaData.description || `Telegram HTTP ${mediaRes.status}`;
          }
        } else {
          telegramError = editData.description || `Telegram HTTP ${editRes.status}`;
        }
      } catch (err) {
        telegramError = err instanceof Error ? err.message : String(err);
      }
    }

    await addLog(
      context.env,
      'UPLOADER',
      'info',
      `Updated "${nextTitle}" (Queue: ok, Website: ${websiteSynced ? 'ok' : websiteError || 'n/a'}, Telegram: ${telegramSynced ? 'ok' : telegramError || 'n/a'})`
    );

    return jsonResponse({
      ok: true,
      item: updatedQueue || { ...item, title: nextTitle, thumbnail_url: nextThumb },
      sync: {
        queue: true,
        website: websiteSynced,
        telegram: telegramSynced,
        websiteError,
        telegramError,
      },
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
