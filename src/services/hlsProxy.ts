import type { Env } from '../types';
import {
  decodeBase64UrlString,
  importHmacKey,
  signHmacWithKey,
  toBase64Url,
  verifyHmac,
} from '../utils/crypto';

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

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
  secretKey?: CryptoKey | null,
  channelSlug?: string
): Promise<string> {
  const encoded = toBase64Url(targetUrl);
  const channelParam = channelSlug ? `&c=${encodeURIComponent(channelSlug)}` : '';
  if (!secretKey) {
    return `${workerOrigin}/hls?u=${encoded}${channelParam}`;
  }
  const sig = await signHmacWithKey(secretKey, encoded);
  return `${workerOrigin}/hls?u=${encoded}${channelParam}&s=${sig}`;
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

function computeLiveStartOffset(lines: string[]): number | null {
  let hasExtInf = false;
  let hasEndList = false;
  let hasStartTag = false;
  let totalDuration = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === '#EXT-X-ENDLIST') hasEndList = true;
    if (trimmed.startsWith('#EXT-X-START:')) hasStartTag = true;
    if (trimmed.startsWith('#EXTINF:')) {
      hasExtInf = true;
      const dur = Number.parseFloat(trimmed.slice('#EXTINF:'.length));
      if (Number.isFinite(dur) && dur > 0) {
        totalDuration += dur;
      }
    }
  }

  if (!hasExtInf || hasEndList || hasStartTag) return null;
  if (totalDuration >= 12) return -10.0;
  if (totalDuration >= 6) return -4.0;
  return null;
}

/**
 * Filters a master M3U8 playlist to remove audio-only #EXT-X-STREAM-INF variants
 * (when video variants exist) and incompatible video codecs (like av01/hvc1/vp09)
 * when H.264 (avc1) variants are available, preventing "audio-only / black screen" playback.
 */
function sanitizeMasterManifestLines(lines: string[]): string[] {
  const hasStreamInf = lines.some((l) => l.trim().startsWith('#EXT-X-STREAM-INF:'));
  if (!hasStreamInf) return lines;

  // Check if at least one H.264 (avc1) video variant exists
  const hasAvc1 = lines.some((l) => {
    const t = l.trim();
    return t.startsWith('#EXT-X-STREAM-INF:') && /avc1/i.test(t) && /RESOLUTION=/i.test(t);
  });

  const out: string[] = [];
  let skipNextUri = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (skipNextUri) {
      // Skip the URI line paired with a filtered #EXT-X-STREAM-INF
      if (trimmed && !trimmed.startsWith('#')) {
        skipNextUri = false;
        continue;
      }
      if (!trimmed) continue;
      skipNextUri = false;
    }

    if (trimmed.startsWith('#EXT-X-STREAM-INF:')) {
      const hasResolution = /RESOLUTION=/i.test(trimmed);
      const codecsMatch = trimmed.match(/CODECS="([^"]+)"/i);
      const codecs = codecsMatch?.[1] ?? '';
      const hasVideoCodec = /(avc1|hvc1|hev1|vp0?9|av01)/i.test(codecs);

      // Drop audio-only stream-inf entries (no resolution and no video codec)
      if (!hasResolution && !hasVideoCodec) {
        skipNextUri = true;
        continue;
      }

      // If H.264 (avc1) is available, drop codecs that commonly cause black-screen audio-only playback
      if (hasAvc1 && codecs && !/avc1/i.test(codecs)) {
        skipNextUri = true;
        continue;
      }
    }

    out.push(line);
  }

  // Safety fallback: if filtering removed everything, return original lines
  const remainingStreamInf = out.some((l) => l.trim().startsWith('#EXT-X-STREAM-INF:'));
  return remainingStreamInf ? out : lines;
}

/**
 * Rewrites every playlist, media segment, init map, and encryption key URI inside an M3U8 manifest
 * so all downstream requests route through the Worker and avoid GoogleVideo IP-lock 403 errors.
 */
export async function rewriteM3u8Manifest(
  manifestText: string,
  manifestUrl: string,
  workerOrigin: string,
  secret?: string,
  channelSlug?: string
): Promise<string> {
  const secretKey = secret ? await importHmacKey(secret) : null;
  const rawLines = manifestText.split(/\r?\n/);
  const lines = sanitizeMasterManifestLines(rawLines);
  const liveStartOffset = computeLiveStartOffset(lines);

  const rewrittenLines = await Promise.all(
    lines.map(async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Inject live delay buffer right after #EXTM3U for smooth playback
      if (liveStartOffset !== null && trimmed === '#EXTM3U') {
        return `#EXTM3U\n#EXT-X-START:TIME-OFFSET=${liveStartOffset.toFixed(1)}`;
      }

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
          const proxiedUrl = await buildSignedHlsUrl(
            workerOrigin,
            absoluteUrl,
            secretKey,
            channelSlug
          );
          updated = updated.replace(`URI="${originalUri}"`, `URI="${proxiedUrl}"`);
        }
        return updated;
      }

      // Non-comment line is a child playlist (.m3u8) or media segment (.ts / .m4s)
      const absoluteUrl = new URL(trimmed, manifestUrl).toString();
      return buildSignedHlsUrl(workerOrigin, absoluteUrl, secretKey, channelSlug);
    })
  );

  return rewrittenLines.join('\n');
}

export function isM3u8Url(targetUrl: string, contentType: string | null = null): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('m3u8')) return true;
  if (
    ct.startsWith('video/') ||
    ct.startsWith('audio/') ||
    ct.includes('mp2t') ||
    ct.includes('mp4') ||
    ct.includes('octet-stream')
  ) {
    return false;
  }
  try {
    const path = new URL(targetUrl).pathname.toLowerCase();
    if (path.endsWith('.m3u8')) return true;
    // YouTube segment URLs can also live under /hls_playlist/.../sq/<num>/...
    if (path.includes('/sq/') || path.includes('/initplayback') || path.includes('/videoplayback')) {
      return false;
    }
    return path.includes('/hls_playlist/') || path.includes('/hls_variant/');
  } catch {
    return false;
  }
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches !== 'undefined' && 'default' in caches) {
    return (caches as unknown as { default: Cache }).default;
  }
  return null;
}

function detectClientTag(targetUrl: string): string {
  try {
    const parsed = new URL(targetUrl);
    const cParam = parsed.searchParams.get('c');
    if (cParam) return cParam.toUpperCase();
    const pathMatch = parsed.pathname.match(/\/c\/([^/]+)/i);
    if (pathMatch?.[1]) return pathMatch[1].toUpperCase();
  } catch {
    // ignore
  }
  return '';
}

export function buildUpstreamHeaders(targetUrl: string, rangeHeader: string | null): Headers {
  const clientTag = detectClientTag(targetUrl);
  const headers = new Headers();

  if (clientTag === 'IOS') {
    headers.set(
      'User-Agent',
      'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)'
    );
  } else if (clientTag === 'ANDROID_VR') {
    headers.set(
      'User-Agent',
      'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'
    );
  } else if (clientTag.startsWith('TVHTML5')) {
    headers.set('User-Agent', 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version');
    headers.set('Origin', 'https://www.youtube.com');
    headers.set('Referer', 'https://www.youtube.com/');
  } else if (clientTag === 'MWEB') {
    headers.set(
      'User-Agent',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1'
    );
    headers.set('Origin', 'https://www.youtube.com');
    headers.set('Referer', 'https://www.youtube.com/');
  } else {
    headers.set('User-Agent', DESKTOP_UA);
    headers.set('Origin', 'https://www.youtube.com');
    headers.set('Referer', 'https://www.youtube.com/');
  }

  if (rangeHeader) {
    headers.set('Range', rangeHeader);
  }

  return headers;
}

export async function fetchWithHeaderTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 10000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractItag(rawUrl: string): string | null {
  const pathMatch = rawUrl.match(/\/itag\/(\d+)/);
  if (pathMatch?.[1]) return pathMatch[1];
  try {
    return new URL(rawUrl).searchParams.get('itag');
  } catch {
    return null;
  }
}

/**
 * Given a fresh master M3U8 text and an expired variant URL, selects the matching
 * variant URL (by itag if present, otherwise first stream/audio variant).
 */
export function findMatchingVariantUrl(
  masterManifestText: string,
  masterUrl: string,
  failedVariantUrl: string
): string | null {
  const failedItag = extractItag(failedVariantUrl);
  const streamCandidates: string[] = [];
  const mediaCandidates: string[] = [];

  for (const rawLine of masterManifestText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('#')) {
      const uriMatch = trimmed.match(/URI="([^"]+)"/);
      if (uriMatch?.[1]) {
        const abs = new URL(uriMatch[1], masterUrl).toString();
        if (failedItag && extractItag(abs) === failedItag) return abs;
        mediaCandidates.push(abs);
      }
      continue;
    }

    const abs = new URL(trimmed, masterUrl).toString();
    if (failedItag && extractItag(abs) === failedItag) return abs;
    streamCandidates.push(abs);
  }

  return streamCandidates[0] ?? mediaCandidates[0] ?? null;
}

/**
 * Fetches an upstream HLS manifest (rewriting URLs) or streams a media segment directly.
 * Caches immutable media segments at the Cloudflare Edge to prevent buffering/stuttering.
 */
export async function proxyHlsTarget(
  request: Request,
  targetUrl: string,
  workerOrigin: string,
  env: Env,
  ctx?: ExecutionContext,
  channelSlug?: string
): Promise<Response> {
  if (!isAllowedMediaUrl(targetUrl)) {
    return Response.json({ error: 'Target domain not allowed' }, { status: 403, headers: CORS_HEADERS });
  }

  const rangeHeader = request.headers.get('Range');
  const isPlaylist = isM3u8Url(targetUrl, null);
  const edgeCache = !isPlaylist && request.method === 'GET' && !rangeHeader
    ? getDefaultEdgeCache()
    : null;
  const segmentCacheKey = edgeCache ? new Request(targetUrl, { method: 'GET' }) : null;

  if (edgeCache && segmentCacheKey) {
    const cachedSeg = await edgeCache.match(segmentCacheKey);
    if (cachedSeg) {
      const headers = new Headers(cachedSeg.headers);
      for (const [k, v] of Object.entries(CORS_HEADERS)) {
        headers.set(k, v);
      }
      headers.set('X-Pivote-Cache', 'HIT');
      return new Response(cachedSeg.body, {
        status: cachedSeg.status,
        headers,
      });
    }
  }

  const upstreamHeaders = buildUpstreamHeaders(targetUrl, rangeHeader);

  const upstream = await fetchWithHeaderTimeout(targetUrl, {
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
  const finalUrl = upstream.url || targetUrl;

  // If it's a playlist (.m3u8), rewrite its internal URLs
  if (isM3u8Url(finalUrl, contentType)) {
    const rawText = await upstream.text();
    const rewritten = await rewriteM3u8Manifest(
      rawText,
      finalUrl,
      workerOrigin,
      env.PROXY_SIGNING_SECRET,
      channelSlug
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
  responseHeaders.set('X-Pivote-Cache', 'MISS');

  const outResponse = new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });

  if (edgeCache && segmentCacheKey && upstream.status === 200 && ctx) {
    ctx.waitUntil(edgeCache.put(segmentCacheKey, outResponse.clone()).catch(() => {}));
  }

  return outResponse;
}
