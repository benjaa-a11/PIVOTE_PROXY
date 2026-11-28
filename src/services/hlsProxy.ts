import type { Env } from '../types';
import { decodeBase64UrlString, signHmac, toBase64Url, verifyHmac } from '../utils/crypto';

const ALLOWED_HOST_SUFFIXES = [
  'googlevideo.com',
  'youtube.com',
  'ytimg.com',
  'ggpht.com',
];

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Origin, Accept, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type',
};

export function isAllowedMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
  } catch {
    return false;
  }
}

export async function buildSignedHlsUrl(
  workerOrigin: string,
  targetUrl: string,
  secret?: string
): Promise<string> {
  const encoded = toBase64Url(targetUrl);
  if (!secret) {
    return `${workerOrigin}/hls?u=${encoded}`;
  }
  const sig = await signHmac(encoded, secret);
  return `${workerOrigin}/hls?u=${encoded}&s=${sig}`;
}

export async function verifyAndDecodeHlsTarget(
  encodedUrl: string,
  signature: string | undefined,
  secret?: string
): Promise<string | null> {
  if (secret) {
    if (!signature) return null;
    const valid = await verifyHmac(encodedUrl, signature, secret);
    if (!valid) return null;
  }

  try {
    const decoded = decodeBase64UrlString(encodedUrl);
    if (!isAllowedMediaUrl(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Rewrites every playlist, media segment, init map, and encryption key URI inside an M3U8 manifest
 * so all downstream requests route through the Worker and avoid GoogleVideo IP-lock 403 errors.
 */
export async function rewriteM3u8Manifest(
  manifestText: string,
  manifestUrl: string,
  workerOrigin: string,
  secret?: string
): Promise<string> {
  const lines = manifestText.split(/\r?\n/);
  const rewrittenLines = await Promise.all(
    lines.map(async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Rewrite URI="..." attributes in tags like #EXT-X-MEDIA, #EXT-X-MAP, #EXT-X-KEY
      if (trimmed.startsWith('#')) {
        if (!trimmed.includes('URI="')) return line;

        const uriRegex = /URI="([^"]+)"/g;
        const matches = [...trimmed.matchAll(uriRegex)];
        if (matches.length === 0) return line;

        let updated = line;
        for (const match of matches) {
          const originalUri = match[1];
          if (!originalUri) continue;
          const absoluteUrl = new URL(originalUri, manifestUrl).toString();
          const proxiedUrl = await buildSignedHlsUrl(workerOrigin, absoluteUrl, secret);
          updated = updated.replace(`URI="${originalUri}"`, `URI="${proxiedUrl}"`);
        }
        return updated;
      }

      // Non-comment line is a child playlist (.m3u8) or media segment (.ts / .m4s)
      const absoluteUrl = new URL(trimmed, manifestUrl).toString();
      return buildSignedHlsUrl(workerOrigin, absoluteUrl, secret);
    })
  );

  return rewrittenLines.join('\n');
}

function isM3u8Response(targetUrl: string, contentType: string | null): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('m3u8')) return true;
  try {
    const path = new URL(targetUrl).pathname.toLowerCase();
    return path.endsWith('.m3u8') || path.includes('/hls_playlist/') || path.includes('/hls_variant/');
  } catch {
    return false;
  }
}

/**
 * Fetches an upstream HLS manifest (rewriting URLs) or streams a media segment directly.
 */
export async function proxyHlsTarget(
  request: Request,
  targetUrl: string,
  workerOrigin: string,
  env: Env
): Promise<Response> {
  if (!isAllowedMediaUrl(targetUrl)) {
    return Response.json({ error: 'Target domain not allowed' }, { status: 403, headers: CORS_HEADERS });
  }

  const upstreamHeaders = new Headers({
    'User-Agent':
      'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)',
    Origin: 'https://www.youtube.com',
    Referer: 'https://www.youtube.com/',
  });

  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    upstreamHeaders.set('Range', rangeHeader);
  }

  const upstream = await fetch(targetUrl, {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: upstreamHeaders,
  });

  if (!upstream.ok && upstream.status !== 206) {
    return new Response(`Upstream media error: ${upstream.status}`, {
      status: upstream.status,
      headers: CORS_HEADERS,
    });
  }

  const contentType = upstream.headers.get('Content-Type');

  // If it's a playlist (.m3u8), rewrite its internal URLs
  if (isM3u8Response(targetUrl, contentType)) {
    const rawText = await upstream.text();
    const rewritten = await rewriteM3u8Manifest(
      rawText,
      targetUrl,
      workerOrigin,
      env.PROXY_SIGNING_SECRET
    );

    return new Response(rewritten, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
    });
  }

  // Media segment (.ts / .m4s / .aac): stream body directly without buffering in Worker memory
  const responseHeaders = new Headers(CORS_HEADERS);
  responseHeaders.set('Content-Type', contentType || 'video/mp2t');

  const contentLength = upstream.headers.get('Content-Length');
  if (contentLength) responseHeaders.set('Content-Length', contentLength);

  const contentRange = upstream.headers.get('Content-Range');
  if (contentRange) responseHeaders.set('Content-Range', contentRange);

  const acceptRanges = upstream.headers.get('Accept-Ranges');
  if (acceptRanges) responseHeaders.set('Accept-Ranges', acceptRanges);

  responseHeaders.set('Cache-Control', 'public, max-age=60');

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
