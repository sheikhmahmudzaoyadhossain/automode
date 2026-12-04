import { isR2Configured, uploadBufferToR2 } from './_r2';
import {
  getSettings,
  jsonResponse,
  requireAuth,
  sbFetch,
  type Env,
} from './_shared';

const ALLOWED_EXT_RE = /\.(jpg|jpeg|png|webp)$/i;

async function sha256Prefix(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 20);
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const form = await context.request.formData();
    const fileEntry = form.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      return jsonResponse({ error: 'file field is required' }, 400);
    }

    const rawName = String(form.get('filename') || fileEntry.name || '').trim();
    const cleanFilename = rawName.split(/[\\/]/).pop()?.trim() || '';
    const extMatch = cleanFilename.match(ALLOWED_EXT_RE);
    if (!cleanFilename || !extMatch) {
      return jsonResponse(
        { error: 'Only .jpg, .jpeg, .png, and .webp filenames are allowed.' },
        400
      );
    }

    const settings = await getSettings(context.env);
    if (!isR2Configured(settings)) {
      return jsonResponse({ error: 'Cloudflare R2 credentials are incomplete.' }, 400);
    }

    const ext = extMatch[1].toLowerCase();
    const keyHash = await sha256Prefix(cleanFilename);
    const r2Key = `safe-photos-sync/${keyHash}.${ext}`;
    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const contentType = fileEntry.type || (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');

    const { publicUrl } = await uploadBufferToR2(settings, r2Key, bytes, contentType);

    const rows = await sbFetch<unknown[]>(
      context.env,
      'safe_photos_sync?on_conflict=filename',
      {
        method: 'POST',
        headers: {
          Prefer: 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify({
          filename: cleanFilename,
          r2_url: publicUrl,
          r2_key: r2Key,
          file_size: bytes.byteLength,
        }),
      }
    );

    return jsonResponse({ ok: true, item: rows?.[0] ?? null });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
