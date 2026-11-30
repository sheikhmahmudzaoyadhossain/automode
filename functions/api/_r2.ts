import { AwsClient } from 'aws4fetch';
import type { AutomationSettings } from './_shared';

export interface R2Config {
  r2_enabled: boolean;
  r2_endpoint: string;
  r2_bucket_name: string;
  r2_access_key_id: string;
  r2_secret_access_key: string;
  r2_public_url: string;
}

export function isR2Configured(cfg: R2Config): boolean {
  return Boolean(
    cfg.r2_endpoint?.trim() &&
      cfg.r2_bucket_name?.trim() &&
      cfg.r2_access_key_id?.trim() &&
      cfg.r2_secret_access_key?.trim() &&
      cfg.r2_public_url?.trim()
  );
}

function createR2Client(cfg: R2Config): AwsClient {
  return new AwsClient({
    accessKeyId: cfg.r2_access_key_id.trim(),
    secretAccessKey: cfg.r2_secret_access_key.trim(),
    service: 's3',
    region: 'auto',
  });
}

function getBucketUrl(cfg: R2Config, key = ''): string {
  const endpoint = cfg.r2_endpoint.trim().replace(/\/+$/, '');
  const bucket = cfg.r2_bucket_name.trim().replace(/^\/+|\/+$/g, '');
  const cleanKey = key.replace(/^\/+/, '');
  return cleanKey ? `${endpoint}/${bucket}/${cleanKey}` : `${endpoint}/${bucket}`;
}

export function buildPublicUrl(cfg: R2Config, key: string): string {
  const pub = cfg.r2_public_url.trim().replace(/\/+$/, '');
  const cleanKey = key.replace(/^\/+/, '');
  return `${pub}/${cleanKey}`;
}

export function extractR2KeyFromPublicUrl(cfg: R2Config, url: string): string | null {
  const pub = (cfg.r2_public_url || '').trim().replace(/\/+$/, '');
  if (!pub || !url.startsWith(`${pub}/`)) return null;
  return url.slice(pub.length + 1);
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24);
}

function extFromContentType(ct: string, fallbackUrl = ''): string {
  const lower = ct.toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('svg')) return 'svg';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  const urlMatch = fallbackUrl.split('?')[0].match(/\.(jpg|jpeg|png|webp|gif|avif|svg)$/i);
  return urlMatch ? urlMatch[1].toLowerCase() : 'jpg';
}

export async function uploadBufferToR2(
  cfg: R2Config,
  key: string,
  buffer: ArrayBuffer | Uint8Array,
  contentType: string
): Promise<{ publicUrl: string; r2Key: string }> {
  const client = createR2Client(cfg);
  const url = getBucketUrl(cfg, key);
  const res = await client.fetch(url, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType || 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000',
    },
    body: buffer,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`R2 upload failed (${res.status}): ${errText}`);
  }

  return {
    publicUrl: buildPublicUrl(cfg, key),
    r2Key: key,
  };
}

export async function mirrorUrlToR2(
  cfg: R2Config,
  sourceUrl: string,
  folder = 'thumbnails'
): Promise<{ publicUrl: string; r2Key: string } | null> {
  if (!cfg.r2_enabled || !isR2Configured(cfg)) return null;
  const trimmed = (sourceUrl || '').trim();
  if (!trimmed) return null;

  const existingKey = extractR2KeyFromPublicUrl(cfg, trimmed);
  if (existingKey) {
    return { publicUrl: trimmed, r2Key: existingKey };
  }

  // Handle base64 data URL (e.g., uploaded logo)
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) return null;
    const contentType = match[1];
    const binStr = atob(match[2]);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    const ext = extFromContentType(contentType);
    const hash = await sha256Hex(trimmed.slice(0, 128) + bytes.length);
    const key = `${folder}/${hash}.${ext}`;
    return uploadBufferToR2(cfg, key, bytes, contentType);
  }

  const res = await fetch(trimmed, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AutoModeR2/1.0)' },
  });
  if (!res.ok) {
    throw new Error(`Failed to download media (${res.status}) from ${trimmed}`);
  }

  const contentType = res.headers.get('content-type') || 'image/jpeg';
  const buffer = await res.arrayBuffer();
  const ext = extFromContentType(contentType, trimmed);
  const hash = await sha256Hex(trimmed);
  const key = `${folder}/${hash}.${ext}`;
  return uploadBufferToR2(cfg, key, buffer, contentType);
}

export async function deleteFromR2(
  cfg: R2Config | AutomationSettings,
  r2Key: string | null | undefined
): Promise<void> {
  if (!r2Key || !isR2Configured(cfg)) return;
  const client = createR2Client(cfg);
  const url = getBucketUrl(cfg, r2Key);
  const res = await client.fetch(url, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new Error(`R2 delete failed (${res.status}): ${errText}`);
  }
}

export async function listR2Stats(
  cfg: R2Config
): Promise<{ objectCount: number; totalBytes: number }> {
  if (!isR2Configured(cfg)) {
    throw new Error('R2 credentials are incomplete.');
  }
  const client = createR2Client(cfg);
  const url = `${getBucketUrl(cfg)}?list-type=2&max-keys=1000`;
  const res = await client.fetch(url, { method: 'GET' });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`R2 connection failed (${res.status}): ${errText}`);
  }
  const xml = await res.text();
  const sizes = [...xml.matchAll(/<Size>(\d+)<\/Size>/g)].map((m) => Number(m[1]));
  const totalBytes = sizes.reduce((acc, n) => acc + (Number.isFinite(n) ? n : 0), 0);
  return { objectCount: sizes.length, totalBytes };
}
