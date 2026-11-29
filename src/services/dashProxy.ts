import type { Env } from '../types';
import {
  decodeBase64UrlString,
  importHmacKey,
  signHmacWithKey,
  toBase64Url,
  verifyHmac,
} from '../utils/crypto';
import {
  buildUpstreamHeaders,
  fetchWithHeaderTimeout,
  isAllowedMediaUrl,
} from './hlsProxy';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Origin, Accept, Content-Type',
  'Access-Control-Expose-Headers':
    'Content-Length, Content-Range, Content-Type, X-Pivote-Status, X-Pivote-Message, X-Pivote-Title, X-Pivote-Scheduled-Text, X-Pivote-Thumbnail',
};

export function unescapeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Builds a path-based proxied DASH URL (`/dash/<sig>/<base64url>[/][templateSuffix]`)
 * so RFC 3986 relative segment URLs (`sq/0`, `sq/105`, `$Number$`, `$Time$`) inside
 * `<BaseURL>`, `<SegmentList>`, and `<SegmentTemplate>` resolve natively in ExoPlayer,
 * MediaKit, Shaka Player, and dash.js without losing query parameters or breaking XML entities.
 */
export async function buildSignedDashUrl(
  workerOrigin: string,
  rawTargetUrl: string,
  secretKey?: CryptoKey | null
): Promise<string> {
  const cleanUrl = unescapeXmlEntities(rawTargetUrl.trim());
  const firstDollar = cleanUrl.indexOf('$');

  if (firstDollar !== -1) {
    const splitSlash = cleanUrl.lastIndexOf('/', firstDollar);
    if (splitSlash > 'https://'.length) {
      const prefix = cleanUrl.slice(0, splitSlash + 1);
      const suffix = cleanUrl.slice(splitSlash + 1);
      const encodedPrefix = toBase64Url(prefix);
      const sig = secretKey ? await signHmacWithKey(secretKey, encodedPrefix) : 'open';
      return `${workerOrigin}/dash/${sig}/${encodedPrefix}/${suffix}`;
    }
  }

  const hasTrailingSlash = cleanUrl.endsWith('/');
  const encoded = toBase64Url(cleanUrl);
  const sig = secretKey ? await signHmacWithKey(secretKey, encoded) : 'open';
  return `${workerOrigin}/dash/${sig}/${encoded}${hasTrailingSlash ? '/' : ''}`;
}

export async function verifyAndResolveDashTarget(
  sig: string,
  encodedBase: string,
  suffixPath: string,
  rawSearch: string,
  secret?: string
): Promise<string | null> {
  if (secret) {
    if (!sig || sig === 'open') return null;
    const valid = await verifyHmac(encodedBase, sig, secret);
    if (!valid) return null;
  }

  try {
    const decodedBase = decodeBase64UrlString(encodedBase);
    let resolved = decodedBase;

    const cleanSuffix = suffixPath.replace(/^\/+/, '');
    if (cleanSuffix) {
      const baseWithSlash = decodedBase.endsWith('/') ? decodedBase : `${decodedBase}/`;
      resolved = new URL(cleanSuffix, baseWithSlash).toString();
    }

    if (rawSearch && rawSearch.length > 1) {
      const extraQuery = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch;
      resolved += (resolved.includes('?') ? '&' : '?') + extraQuery;
    }

    if (!isAllowedMediaUrl(resolved)) return null;
    return resolved;
  } catch {
    return null;
  }
}

/**
 * Keeps universally supported H.264 (avc1) video + AAC (mp4a) audio AdaptationSets
 * when present, avoiding black-screen or codec errors on devices without AV1/VP9/Opus,
 * and removes any ContentProtection tags so the MPD is 100% Clear / Libre (no ClearKeys).
 */
function sanitizeMpdXml(xml: string): string {
  // Remove ContentProtection elements (ensures Clear / no-DRM playback)
  let cleaned = xml
    .replace(/<ContentProtection\b[^>]*\/>/gi, '')
    .replace(/<ContentProtection\b[^>]*>[\s\S]*?<\/ContentProtection>/gi, '');

  const adaptationRegex = /<AdaptationSet\b[\s\S]*?<\/AdaptationSet>/gi;
  const sets = cleaned.match(adaptationRegex);
  if (!sets || sets.length <= 1) return cleaned;

  const isVideoSet = (s: string) =>
    /mimeType=["']video\//i.test(s) || /contentType=["']video["']/i.test(s);
  const isAudioSet = (s: string) =>
    /mimeType=["']audio\//i.test(s) || /contentType=["']audio["']/i.test(s);

  const hasAvc1Video = sets.some((s) => isVideoSet(s) && /codecs=["'][^"']*avc1/i.test(s));
  const hasMp4aAudio = sets.some((s) => isAudioSet(s) && /codecs=["'][^"']*mp4a/i.test(s));

  cleaned = cleaned.replace(adaptationRegex, (block) => {
    if (hasAvc1Video && isVideoSet(block) && !/codecs=["'][^"']*avc1/i.test(block)) {
      return '';
    }
    if (hasMp4aAudio && isAudioSet(block) && !/codecs=["'][^"']*mp4a/i.test(block)) {
      return '';
    }
    return block;
  });

  return cleaned;
}

function tuneMpdRootAttributes(xml: string): string {
  return xml.replace(/<MPD\b([^>]*)>/i, (_full, attrs: string) => {
    let updated = attrs;

    // Set a 10-second live presentation delay so playback stays smooth and never cuts out
    if (/suggestedPresentationDelay=/i.test(updated)) {
      updated = updated.replace(
        /suggestedPresentationDelay=["'][^"']*["']/i,
        'suggestedPresentationDelay="PT10.0S"'
      );
    } else {
      updated += ' suggestedPresentationDelay="PT10.0S"';
    }

    if (/minBufferTime=/i.test(updated)) {
      updated = updated.replace(/minBufferTime=["'][^"']*["']/i, 'minBufferTime="PT4.0S"');
    } else {
      updated += ' minBufferTime="PT4.0S"';
    }

    return `<MPD${updated}>`;
  });
}

async function replaceAsync(
  input: string,
  regex: RegExp,
  replacer: (...args: string[]) => Promise<string>
): Promise<string> {
  const matches = [...input.matchAll(regex)];
  if (matches.length === 0) return input;

  const replacements = await Promise.all(matches.map((m) => replacer(...(m as unknown as string[]))));
  let result = '';
  let lastIndex = 0;

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const idx = m.index ?? 0;
    result += input.slice(lastIndex, idx) + replacements[i];
    lastIndex = idx + m[0].length;
  }
  result += input.slice(lastIndex);
  return result;
}

/**
 * Rewrites a YouTube MPEG-DASH (.mpd) manifest so:
 * 1. `<Location>` points back to `/player/<slug>.mpd` on our Worker (automatic token renewal!)
 * 2. All `<BaseURL>` and segment URLs route through `/dash/<sig>/<b64>/...` (no IP-lock 403s)
 * 3. Only clean H.264 + AAC Clear streams are exposed with a 10s live stability buffer
 */
export async function rewriteDashMpdManifest(
  mpdXml: string,
  manifestUrl: string,
  workerOrigin: string,
  secret?: string,
  channelSlug?: string
): Promise<string> {
  const secretKey = secret ? await importHmacKey(secret) : null;
  let xml = sanitizeMpdXml(mpdXml);
  xml = tuneMpdRootAttributes(xml);

  // Rewrite <Location> so dynamic MPD refreshes always hit our Worker and auto-renew tokens
  if (channelSlug) {
    const selfMpdUrl = `${workerOrigin}/player/${encodeURIComponent(channelSlug)}.mpd`;
    if (/<Location\b[^>]*>[\s\S]*?<\/Location>/i.test(xml)) {
      xml = xml.replace(
        /<Location\b[^>]*>[\s\S]*?<\/Location>/gi,
        `<Location>${selfMpdUrl}</Location>`
      );
    }
  } else {
    xml = xml.replace(/<Location\b[^>]*>[\s\S]*?<\/Location>/gi, '');
  }

  const hasBaseUrlTag = /<BaseURL\b/i.test(xml);

  // Rewrite <BaseURL>...</BaseURL>
  xml = await replaceAsync(
    xml,
    /<BaseURL(\b[^>]*)>([\s\S]*?)<\/BaseURL>/gi,
    async (_full, attrs, innerUrl) => {
      const unescaped = unescapeXmlEntities(innerUrl.trim());
      const absolute = new URL(unescaped, manifestUrl).toString();
      const proxied = await buildSignedDashUrl(workerOrigin, absolute, secretKey);
      return `<BaseURL${attrs}>${proxied}</BaseURL>`;
    }
  );

  // Rewrite absolute or root-relative URLs in initialization, media, sourceURL, index attributes
  xml = await replaceAsync(
    xml,
    /\b(initialization|media|sourceURL|index)=(["'])([^"']+)\2/gi,
    async (full, attrName, quote, rawVal) => {
      const unescaped = unescapeXmlEntities(rawVal.trim());
      if (
        unescaped.startsWith('https://') ||
        unescaped.startsWith('http://') ||
        unescaped.startsWith('/') ||
        !hasBaseUrlTag
      ) {
        const absolute = new URL(unescaped, manifestUrl).toString();
        const proxied = await buildSignedDashUrl(workerOrigin, absolute, secretKey);
        return `${attrName}=${quote}${proxied}${quote}`;
      }
      return full;
    }
  );

  return xml;
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches !== 'undefined' && 'default' in caches) {
    return (caches as unknown as { default: Cache }).default;
  }
  return null;
}

/**
 * Fetches and rewrites a live MPEG-DASH (.mpd) manifest from YouTube.
 */
export async function proxyDashManifest(
  dashManifestUrl: string,
  workerOrigin: string,
  env: Env,
  channelSlug?: string
): Promise<Response> {
  if (!isAllowedMediaUrl(dashManifestUrl)) {
    return Response.json(
      { error: 'Target DASH domain not allowed' },
      { status: 403, headers: CORS_HEADERS }
    );
  }

  const upstream = await fetchWithHeaderTimeout(dashManifestUrl, {
    method: 'GET',
    headers: buildUpstreamHeaders(dashManifestUrl, null),
  });

  if (!upstream.ok) {
    return new Response(`Upstream DASH manifest error: ${upstream.status}`, {
      status: upstream.status,
      headers: CORS_HEADERS,
    });
  }

  const rawXml = await upstream.text();
  const finalManifestUrl = upstream.url || dashManifestUrl;
  const rewrittenXml = await rewriteDashMpdManifest(
    rawXml,
    finalManifestUrl,
    workerOrigin,
    env.PROXY_SIGNING_SECRET,
    channelSlug
  );

  return new Response(rewrittenXml, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/dash+xml; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    },
  });
}

/**
 * Streams a binary fMP4 DASH initialization or media segment from GoogleVideo
 * with Range support and Cloudflare Edge Caching.
 */
export async function proxyDashSegment(
  request: Request,
  targetUrl: string,
  ctx?: ExecutionContext
): Promise<Response> {
  if (!isAllowedMediaUrl(targetUrl)) {
    return Response.json(
      { error: 'Target segment domain not allowed' },
      { status: 403, headers: CORS_HEADERS }
    );
  }

  const rangeHeader = request.headers.get('Range');
  const edgeCache =
    request.method === 'GET' && !rangeHeader ? getDefaultEdgeCache() : null;
  const cacheKey = edgeCache ? new Request(targetUrl, { method: 'GET' }) : null;

  if (edgeCache && cacheKey) {
    const hit = await edgeCache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      for (const [k, v] of Object.entries(CORS_HEADERS)) {
        headers.set(k, v);
      }
      headers.set('X-Pivote-Cache', 'HIT');
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  const upstream = await fetchWithHeaderTimeout(targetUrl, {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: buildUpstreamHeaders(targetUrl, rangeHeader),
  });

  if (!upstream.ok && upstream.status !== 206) {
    return new Response(`Upstream DASH segment error: ${upstream.status}`, {
      status: upstream.status,
      headers: CORS_HEADERS,
    });
  }

  const responseHeaders = new Headers(CORS_HEADERS);
  responseHeaders.set(
    'Content-Type',
    upstream.headers.get('Content-Type') || 'video/mp4'
  );

  const contentLength = upstream.headers.get('Content-Length');
  if (contentLength) responseHeaders.set('Content-Length', contentLength);

  const contentRange = upstream.headers.get('Content-Range');
  if (contentRange) responseHeaders.set('Content-Range', contentRange);

  const acceptRanges = upstream.headers.get('Accept-Ranges');
  if (acceptRanges) responseHeaders.set('Accept-Ranges', acceptRanges);

  responseHeaders.set('Cache-Control', 'public, max-age=120');
  responseHeaders.set('X-Pivote-Cache', 'MISS');

  const outResponse = new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });

  if (edgeCache && cacheKey && upstream.status === 200 && ctx) {
    ctx.waitUntil(edgeCache.put(cacheKey, outResponse.clone()).catch(() => {}));
  }

  return outResponse;
}
