import type { Env, ExtractedStream } from '../types';
import { logger } from '../utils/logger';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const YOUTUBE_CONSENT_COOKIE = 'CONSENT=YES+cb.20210328-17-p0.en+FX+999; SOCS=CAI';

interface PlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
  };
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    isLive?: boolean;
    isLiveContent?: boolean;
  };
  streamingData?: {
    hlsManifestUrl?: string;
    expiresInSeconds?: string;
  };
}

export class YouTubeExtractionError extends Error {
  constructor(
    public readonly code: 'INVALID_URL' | 'CHANNEL_OFFLINE' | 'EXTRACTION_BLOCKED' | 'UPSTREAM_ERROR',
    message: string,
    public readonly statusCode: number = 502
  ) {
    super(message);
    this.name = 'YouTubeExtractionError';
  }
}

/**
 * Extracts a 11-char YouTube video ID if directly present in the URL.
 */
export function extractDirectVideoId(inputUrl: string): string | null {
  const trimmed = inputUrl.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }

    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
      return vParam;
    }

    const liveMatch = parsed.pathname.match(/\/(?:live|embed|shorts)\/([a-zA-Z0-9_-]{11})/);
    if (liveMatch?.[1]) {
      return liveMatch[1];
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Fast O(n) brace-balanced JSON extractor for `ytInitialPlayerResponse = {...}`.
 * Avoids catastrophic regex backtracking on large YouTube HTML pages.
 */
export function extractBalancedJsonObject(html: string, marker: string): string | null {
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) return null;

  const startBrace = html.indexOf('{', markerIndex + marker.length);
  if (startBrace === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startBrace; i < html.length; i++) {
    const ch = html[i]!;

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return html.slice(startBrace, i + 1);
      }
    }
  }

  return null;
}

function parsePlayerResponseFromHtml(html: string): PlayerResponse | null {
  const markers = [
    'var ytInitialPlayerResponse =',
    'ytInitialPlayerResponse =',
    'window["ytInitialPlayerResponse"] =',
  ];

  for (const marker of markers) {
    const jsonText = extractBalancedJsonObject(html, marker);
    if (jsonText) {
      try {
        return JSON.parse(jsonText) as PlayerResponse;
      } catch {
        // Try next marker
      }
    }
  }

  return null;
}

function extractCanonicalVideoId(html: string, finalUrl: string): string | null {
  const fromFinal = extractDirectVideoId(finalUrl);
  if (fromFinal) return fromFinal;

  const canonicalMatch = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i);
  if (canonicalMatch?.[1]) {
    const fromCanonical = extractDirectVideoId(canonicalMatch[1]);
    if (fromCanonical) return fromCanonical;
  }

  const videoIdMatch = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
  return videoIdMatch?.[1] ?? null;
}

function validateAndNormalizeYoutubeUrl(youtubeUrl: string): string {
  const trimmed = youtubeUrl.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return `https://www.youtube.com/watch?v=${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new YouTubeExtractionError('INVALID_URL', 'Invalid YouTube URL format', 400);
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host !== 'youtube.com' &&
    !host.endsWith('.youtube.com') &&
    host !== 'youtu.be'
  ) {
    throw new YouTubeExtractionError('INVALID_URL', `Unsupported host: ${host}`, 400);
  }

  return parsed.toString();
}

function extractVisitorData(html: string): string | undefined {
  const match = html.match(/"visitorData":"([^"]+)"/);
  return match?.[1];
}

function buildCookieHeader(env?: Env): string {
  if (env?.YOUTUBE_COOKIES && env.YOUTUBE_COOKIES.trim()) {
    return `${YOUTUBE_CONSENT_COOKIE}; ${env.YOUTUBE_COOKIES.trim()}`;
  }
  return YOUTUBE_CONSENT_COOKIE;
}

interface InnertubeClientProfile {
  name: string;
  userAgent: string;
  client: Record<string, unknown>;
  thirdParty?: { embedUrl: string };
}

const INNERTUBE_PROFILES: InnertubeClientProfile[] = [
  {
    name: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
    userAgent: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
    client: {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
      clientVersion: '2.0',
      hl: 'es',
      gl: 'AR',
    },
    thirdParty: { embedUrl: 'https://www.youtube.com/' },
  },
  {
    name: 'IOS',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)',
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.0.22D63',
      hl: 'es',
      gl: 'AR',
    },
  },
  {
    name: 'WEB_EMBEDDED_PLAYER',
    userAgent: DESKTOP_UA,
    client: {
      clientName: 'WEB_EMBEDDED_PLAYER',
      clientVersion: '1.20250312.01.00',
      hl: 'es',
      gl: 'AR',
    },
    thirdParty: { embedUrl: 'https://www.youtube.com/' },
  },
  {
    name: 'ANDROID_VR',
    userAgent: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.65.10',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      hl: 'es',
      gl: 'AR',
    },
  },
  {
    name: 'TVHTML5',
    userAgent: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
    client: {
      clientName: 'TVHTML5',
      clientVersion: '7.20250312.16.00',
      hl: 'es',
      gl: 'AR',
    },
  },
  {
    name: 'MWEB',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
    client: {
      clientName: 'MWEB',
      clientVersion: '2.20250312.01.00',
      hl: 'es',
      gl: 'AR',
    },
  },
];

async function queryInnertubePlayer(
  videoId: string,
  profile: InnertubeClientProfile,
  visitorData?: string,
  env?: Env
): Promise<PlayerResponse | null> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': profile.userAgent,
    Origin: 'https://www.youtube.com',
    Referer: `https://www.youtube.com/watch?v=${videoId}`,
  };

  if (visitorData) {
    headers['X-Goog-Visitor-Id'] = visitorData;
  }
  if (env?.YOUTUBE_COOKIES) {
    headers['Cookie'] = buildCookieHeader(env);
  }

  const clientContext = visitorData
    ? { ...profile.client, visitorData }
    : profile.client;

  const context: Record<string, unknown> = { client: clientContext };
  if (profile.thirdParty) {
    context.thirdParty = profile.thirdParty;
  }

  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      videoId,
      context,
      contentCheckOk: true,
      racyCheckOk: true,
    }),
  });

  if (!res.ok) {
    return null;
  }

  return (await res.json()) as PlayerResponse;
}

function buildExtractedStream(
  player: PlayerResponse,
  fallbackVideoId: string,
  extractor: string
): ExtractedStream | null {
  const hlsUrl = player.streamingData?.hlsManifestUrl;
  if (!hlsUrl) return null;

  const expiresInSec = Number(player.streamingData?.expiresInSeconds ?? '1800');
  const now = Date.now();
  const safeTtlMs = Math.max(60, Math.min(expiresInSec - 120, 1800)) * 1000;

  return {
    videoId: player.videoDetails?.videoId ?? fallbackVideoId,
    hlsManifestUrl: hlsUrl,
    title: player.videoDetails?.title,
    author: player.videoDetails?.author,
    isLive: Boolean(player.videoDetails?.isLive ?? player.videoDetails?.isLiveContent ?? true),
    extractor,
    extractedAt: now,
    expiresAt: now + safeTtlMs,
  };
}

/**
 * Resolves a YouTube live channel URL (e.g., https://www.youtube.com/@luzutv/live)
 * or watch URL into an active HLS manifest URL using a multi-client fallback chain.
 */
export async function extractYouTubeLiveStream(youtubeUrl: string, env?: Env): Promise<ExtractedStream> {
  const targetUrl = validateAndNormalizeYoutubeUrl(youtubeUrl);
  let videoId = extractDirectVideoId(targetUrl);
  let htmlPlayer: PlayerResponse | null = null;
  let visitorData: string | undefined;
  const cookieHeader = buildCookieHeader(env);

  // Step 1: If we don't have a direct videoId (e.g. /@luzutv/live), fetch the page
  // to resolve the active live broadcast, visitorData, and inspect ytInitialPlayerResponse.
  if (!videoId) {
    const pageRes = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
        Cookie: cookieHeader,
      },
    });

    if (!pageRes.ok) {
      throw new YouTubeExtractionError(
        'UPSTREAM_ERROR',
        `YouTube page fetch failed with HTTP ${pageRes.status}`,
        502
      );
    }

    const html = await pageRes.text();
    videoId = extractCanonicalVideoId(html, pageRes.url);
    visitorData = extractVisitorData(html);
    htmlPlayer = parsePlayerResponseFromHtml(html);

    if (htmlPlayer) {
      const fromHtml = buildExtractedStream(htmlPlayer, videoId ?? '', 'html:ytInitialPlayerResponse');
      if (fromHtml) {
        return fromHtml;
      }

      const status = htmlPlayer.playabilityStatus?.status;
      if (status === 'LIVE_STREAM_OFFLINE') {
        throw new YouTubeExtractionError(
          'CHANNEL_OFFLINE',
          htmlPlayer.playabilityStatus?.reason || 'The channel is currently offline',
          404
        );
      }
    }
  }

  if (!videoId) {
    throw new YouTubeExtractionError(
      'CHANNEL_OFFLINE',
      'No active live videoId found for this channel',
      404
    );
  }

  // Step 2: Query Innertube player API across multiple client profiles (with visitorData + cookies)
  let lastStatus: string | undefined;
  let lastReason: string | undefined;

  for (const profile of INNERTUBE_PROFILES) {
    try {
      const player = await queryInnertubePlayer(videoId, profile, visitorData, env);
      if (!player) continue;

      const extracted = buildExtractedStream(player, videoId, `innertube:${profile.name}`);
      if (extracted) {
        return extracted;
      }

      lastStatus = player.playabilityStatus?.status;
      lastReason = player.playabilityStatus?.reason;
      logger.warn('Innertube profile did not return hlsManifestUrl', {
        profile: profile.name,
        videoId,
        status: lastStatus,
        reason: lastReason,
      });

      if (lastStatus === 'LIVE_STREAM_OFFLINE') {
        throw new YouTubeExtractionError(
          'CHANNEL_OFFLINE',
          lastReason || 'Live stream is offline',
          404
        );
      }
    } catch (err) {
      if (err instanceof YouTubeExtractionError) throw err;
      logger.warn('Innertube profile threw error', {
        profile: profile.name,
        videoId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Step 3: Fallback to /embed/ and /watch?v= HTML pages
  const htmlFallbacks = [
    { name: 'html:embed-fallback', url: `https://www.youtube.com/embed/${videoId}` },
    ...(!htmlPlayer
      ? [{ name: 'html:watch-fallback', url: `https://www.youtube.com/watch?v=${videoId}` }]
      : []),
  ];

  for (const fb of htmlFallbacks) {
    const fbRes = await fetch(fb.url, {
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
        Cookie: cookieHeader,
      },
    });
    if (fbRes.ok) {
      const html = await fbRes.text();
      const fbPlayer = parsePlayerResponseFromHtml(html);
      if (fbPlayer) {
        const extracted = buildExtractedStream(fbPlayer, videoId, fb.name);
        if (extracted) return extracted;
        lastStatus = fbPlayer.playabilityStatus?.status ?? lastStatus;
        lastReason = fbPlayer.playabilityStatus?.reason ?? lastReason;
      }
    }
  }

  if (lastStatus === 'LOGIN_REQUIRED' || lastStatus === 'UNPLAYABLE') {
    throw new YouTubeExtractionError(
      'EXTRACTION_BLOCKED',
      lastReason || `YouTube blocked extraction (${lastStatus})`,
      503
    );
  }

  throw new YouTubeExtractionError(
    'CHANNEL_OFFLINE',
    lastReason || 'Live HLS manifest not available for this URL',
    404
  );
}
