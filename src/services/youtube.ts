import type {
  ChannelStatusResult,
  EmbedStatusResult,
  Env,
  ExtractedStream,
  ScheduledBroadcast,
} from '../types';
import { logger } from '../utils/logger';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const YOUTUBE_CONSENT_COOKIE = 'CONSENT=YES+cb.20210328-17-p0.en+FX+999; SOCS=CAI';

interface TextRun {
  text?: string;
}

interface TextContainer {
  simpleText?: string;
  runs?: TextRun[];
}

interface PlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
    liveStreamability?: {
      liveStreamabilityRenderer?: {
        videoId?: string;
        offlineSlate?: {
          liveStreamOfflineSlateRenderer?: {
            scheduledStartTime?: string;
            mainText?: TextContainer;
            subtitleText?: TextContainer;
            thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> };
          };
        };
      };
    };
  };
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    isLive?: boolean;
    isLiveContent?: boolean;
    isUpcoming?: boolean;
    thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> };
  };
  microformat?: {
    playerMicroformatRenderer?: {
      liveBroadcastDetails?: {
        isLiveNow?: boolean;
        startTimestamp?: string;
      };
    };
  };
  streamingData?: {
    hlsManifestUrl?: string;
    dashManifestUrl?: string;
    expiresInSeconds?: string;
  };
}

export class YouTubeExtractionError extends Error {
  constructor(
    public readonly code:
      | 'INVALID_URL'
      | 'CHANNEL_OFFLINE'
      | 'CHANNEL_SCHEDULED'
      | 'EXTRACTION_BLOCKED'
      | 'UPSTREAM_ERROR',
    message: string,
    public readonly statusCode: number = 502,
    public readonly details?: {
      status?: 'offline' | 'scheduled';
      scheduled?: ScheduledBroadcast;
      upcoming?: ScheduledBroadcast[];
    }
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

function parseCookieInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Support Netscape cookies.txt format (tab-separated lines)
  if (trimmed.includes('\t')) {
    const pairs: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const l = line.trim();
      if (!l || l.startsWith('#')) continue;
      const parts = l.split('\t');
      if (parts.length >= 7 && parts[5] && parts[6] !== undefined) {
        pairs.push(`${parts[5]}=${parts[6]}`);
      }
    }
    if (pairs.length > 0) {
      return pairs.join('; ');
    }
  }

  return trimmed;
}

function buildCookieHeader(env?: Env): string {
  const parsed = env?.YOUTUBE_COOKIES ? parseCookieInput(env.YOUTUBE_COOKIES) : '';
  if (parsed) {
    return `${YOUTUBE_CONSENT_COOKIE}; ${parsed}`;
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
    Referer: profile.thirdParty
      ? `https://www.youtube.com/embed/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`,
    Cookie: buildCookieHeader(env),
  };

  if (visitorData) {
    headers['X-Goog-Visitor-Id'] = visitorData;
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
  extractor: string,
  requireDash = false
): ExtractedStream | null {
  const hlsUrl = player.streamingData?.hlsManifestUrl;
  const dashUrl = player.streamingData?.dashManifestUrl;

  if (requireDash && !dashUrl) return null;
  if (!hlsUrl && !dashUrl) return null;

  const expiresInSec = Number(player.streamingData?.expiresInSeconds ?? '1800');
  const now = Date.now();
  const safeTtlMs = Math.max(60, Math.min(expiresInSec - 120, 1800)) * 1000;

  return {
    videoId: player.videoDetails?.videoId ?? fallbackVideoId,
    hlsManifestUrl: hlsUrl ?? '',
    dashManifestUrl: dashUrl,
    title: player.videoDetails?.title,
    author: player.videoDetails?.author,
    isLive: Boolean(player.videoDetails?.isLive ?? player.videoDetails?.isLiveContent ?? true),
    extractor,
    extractedAt: now,
    expiresAt: now + safeTtlMs,
  };
}

function readTextContainer(tc?: TextContainer): string | undefined {
  if (!tc) return undefined;
  if (tc.simpleText) return tc.simpleText;
  if (Array.isArray(tc.runs)) {
    const joined = tc.runs.map((r) => r.text ?? '').join('').trim();
    return joined || undefined;
  }
  return undefined;
}

function pickBestThumbnail(thumbnails?: Array<{ url?: string; width?: number }>): string | undefined {
  if (!thumbnails || thumbnails.length === 0) return undefined;
  return thumbnails[thumbnails.length - 1]?.url ?? thumbnails[0]?.url;
}

function extractScheduleFromPlayer(
  player: PlayerResponse | null,
  fallbackVideoId?: string
): ScheduledBroadcast | undefined {
  if (!player) return undefined;

  const slate =
    player.playabilityStatus?.liveStreamability?.liveStreamabilityRenderer?.offlineSlate
      ?.liveStreamOfflineSlateRenderer;
  const liveDetails = player.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;
  const videoId =
    player.videoDetails?.videoId ??
    player.playabilityStatus?.liveStreamability?.liveStreamabilityRenderer?.videoId ??
    fallbackVideoId;

  const epochSec = slate?.scheduledStartTime ? Number(slate.scheduledStartTime) : undefined;
  const isoFromSlate =
    epochSec && Number.isFinite(epochSec) ? new Date(epochSec * 1000).toISOString() : undefined;
  const isoStart = liveDetails?.startTimestamp ?? isoFromSlate;
  const timestamp = epochSec && Number.isFinite(epochSec)
    ? epochSec
    : isoStart
      ? Math.floor(Date.parse(isoStart) / 1000)
      : undefined;

  const countdownText = readTextContainer(slate?.mainText);
  const scheduledText = readTextContainer(slate?.subtitleText);
  const isUpcoming = Boolean(player.videoDetails?.isUpcoming || slate?.scheduledStartTime || isoStart);

  if (!isUpcoming || !videoId) return undefined;

  return {
    videoId,
    title: player.videoDetails?.title || 'Transmisión programada',
    scheduledStartTime: isoStart,
    scheduledTimestamp: timestamp,
    scheduledText,
    countdownText,
    thumbnailUrl:
      pickBestThumbnail(slate?.thumbnail?.thumbnails) ??
      pickBestThumbnail(player.videoDetails?.thumbnail?.thumbnails),
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

function buildChannelStreamsUrl(youtubeUrl: string): string | null {
  try {
    const parsed = new URL(youtubeUrl);
    const cleanPath = parsed.pathname.replace(/\/(live|streams|videos|featured)\/?$/i, '');
    if (
      cleanPath.startsWith('/@') ||
      cleanPath.startsWith('/channel/') ||
      cleanPath.startsWith('/c/') ||
      cleanPath.startsWith('/user/')
    ) {
      return `https://www.youtube.com${cleanPath}/streams`;
    }
  } catch {
    return null;
  }
  return null;
}

function extractUpcomingFromInitialData(html: string): ScheduledBroadcast[] {
  const markers = ['var ytInitialData =', 'window["ytInitialData"] ='];
  let rawJson: string | null = null;
  for (const m of markers) {
    rawJson = extractBalancedJsonObject(html, m);
    if (rawJson) break;
  }
  if (!rawJson) return [];

  let data: unknown;
  try {
    data = JSON.parse(rawJson);
  } catch {
    return [];
  }

  const found = new Map<string, ScheduledBroadcast>();
  const stack: unknown[] = [data];

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        stack.push(node[i]);
      }
      continue;
    }

    const record = node as Record<string, unknown>;
    if (
      typeof record.videoId === 'string' &&
      record.upcomingEventData &&
      typeof record.upcomingEventData === 'object'
    ) {
      const upcoming = record.upcomingEventData as {
        startTime?: string;
        upcomingEventText?: TextContainer;
      };
      const epochSec = upcoming.startTime ? Number(upcoming.startTime) : undefined;
      const title = readTextContainer(record.title as TextContainer | undefined) || 'Próxima transmisión';
      const thumbs = (record.thumbnail as { thumbnails?: Array<{ url?: string; width?: number }> } | undefined)
        ?.thumbnails;
      const publishedText = readTextContainer(record.publishedTimeText as TextContainer | undefined);

      found.set(record.videoId, {
        videoId: record.videoId,
        title,
        scheduledStartTime:
          epochSec && Number.isFinite(epochSec) ? new Date(epochSec * 1000).toISOString() : undefined,
        scheduledTimestamp: epochSec && Number.isFinite(epochSec) ? epochSec : undefined,
        scheduledText: readTextContainer(upcoming.upcomingEventText) ?? publishedText,
        thumbnailUrl: pickBestThumbnail(thumbs),
        url: `https://www.youtube.com/watch?v=${record.videoId}`,
      });
    }

    for (const val of Object.values(record)) {
      if (val && typeof val === 'object') {
        stack.push(val);
      }
    }
  }

  return [...found.values()].sort(
    (a, b) => (a.scheduledTimestamp ?? Number.MAX_SAFE_INTEGER) - (b.scheduledTimestamp ?? Number.MAX_SAFE_INTEGER)
  );
}

async function fetchUpcomingFromChannelStreams(
  youtubeUrl: string,
  cookieHeader: string
): Promise<ScheduledBroadcast[]> {
  const streamsUrl = buildChannelStreamsUrl(youtubeUrl);
  if (!streamsUrl) return [];

  try {
    const res = await fetch(streamsUrl, {
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
        Cookie: cookieHeader,
      },
    });
    if (!res.ok) return [];
    const html = await res.text();
    return extractUpcomingFromInitialData(html);
  } catch {
    return [];
  }
}

async function throwOfflineOrScheduled(
  targetUrl: string,
  cookieHeader: string,
  player: PlayerResponse | null,
  videoId?: string
): Promise<never> {
  const fromPlayer = extractScheduleFromPlayer(player, videoId);
  const fromStreams = await fetchUpcomingFromChannelStreams(targetUrl, cookieHeader);

  const upcomingMap = new Map<string, ScheduledBroadcast>();
  if (fromPlayer) {
    upcomingMap.set(fromPlayer.videoId, fromPlayer);
  }
  for (const item of fromStreams) {
    if (!upcomingMap.has(item.videoId)) {
      upcomingMap.set(item.videoId, item);
    }
  }

  const upcoming = [...upcomingMap.values()];
  const primary = fromPlayer ?? upcoming[0];

  if (primary) {
    throw new YouTubeExtractionError(
      'CHANNEL_SCHEDULED',
      'Este canal no está transmitiendo en vivo ahora, pero tiene programación próxima.',
      404,
      {
        status: 'scheduled',
        scheduled: primary,
        upcoming,
      }
    );
  }

  throw new YouTubeExtractionError(
    'CHANNEL_OFFLINE',
    'Este canal actualmente no está transmitiendo en vivo ni tiene programación próxima.',
    404,
    {
      status: 'offline',
      upcoming: [],
    }
  );
}

/**
 * Resolves a YouTube live channel URL (e.g., https://www.youtube.com/@luzutv/live)
 * or watch URL into an active HLS manifest URL using a multi-client fallback chain.
 */
export async function extractYouTubeLiveStream(
  youtubeUrl: string,
  env?: Env,
  options?: { requireDash?: boolean }
): Promise<ExtractedStream> {
  const requireDash = Boolean(options?.requireDash);
  const rawTargetUrl = validateAndNormalizeYoutubeUrl(youtubeUrl);
  let videoId = extractDirectVideoId(rawTargetUrl);
  const targetUrl = normalizeLiveChannelUrl(rawTargetUrl, videoId);
  let htmlPlayer: PlayerResponse | null = null;
  let lastPlayer: PlayerResponse | null = null;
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
    visitorData = extractVisitorData(html);
    htmlPlayer = parsePlayerResponseFromHtml(html);
    lastPlayer = htmlPlayer;
    videoId =
      extractActiveLiveVideoIdFromHtml(html, pageRes.url) ??
      extractCanonicalVideoId(html, pageRes.url);

    if (htmlPlayer) {
      const status = htmlPlayer.playabilityStatus?.status;
      if (status === 'LIVE_STREAM_OFFLINE' || htmlPlayer.videoDetails?.isUpcoming) {
        await throwOfflineOrScheduled(targetUrl, cookieHeader, htmlPlayer, videoId ?? undefined);
      }
    }
  }

  if (!videoId) {
    await throwOfflineOrScheduled(targetUrl, cookieHeader, htmlPlayer);
  }

  // Ensure we have visitorData even for direct /watch?v= URLs
  if (!visitorData) {
    try {
      const embedRes = await fetch(`https://www.youtube.com/embed/${videoId}`, {
        headers: {
          'User-Agent': DESKTOP_UA,
          'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
          Cookie: cookieHeader,
        },
      });
      if (embedRes.ok) {
        const embedHtml = await embedRes.text();
        visitorData = extractVisitorData(embedHtml);
        const embedPlayer = parsePlayerResponseFromHtml(embedHtml);
        if (embedPlayer) {
          lastPlayer = lastPlayer ?? embedPlayer;
          if (embedPlayer.playabilityStatus?.status === 'LIVE_STREAM_OFFLINE') {
            await throwOfflineOrScheduled(targetUrl, cookieHeader, embedPlayer, videoId);
          }
        }
      }
    } catch {
      // Continue without visitorData
    }
  }

  // Step 2: Query Innertube player API across multiple client profiles (with visitorData + cookies)
  let lastStatus: string | undefined;
  let lastReason: string | undefined;

  const orderedProfiles = requireDash
    ? [
        ...INNERTUBE_PROFILES.filter((p) => p.name === 'ANDROID_VR'),
        ...INNERTUBE_PROFILES.filter((p) => p.name !== 'ANDROID_VR' && p.name !== 'IOS'),
      ]
    : INNERTUBE_PROFILES;

  for (const profile of orderedProfiles) {
    try {
      const player = await queryInnertubePlayer(videoId, profile, visitorData, env);
      if (!player) continue;
      lastPlayer = player;

      const extracted = buildExtractedStream(
        player,
        videoId,
        `innertube:${profile.name}`,
        requireDash
      );
      if (extracted && (requireDash ? Boolean(extracted.dashManifestUrl) : Boolean(extracted.hlsManifestUrl))) {
        return extracted;
      }

      lastStatus = player.playabilityStatus?.status;
      lastReason = player.playabilityStatus?.reason;
      logger.warn('Innertube profile did not return requested manifest', {
        profile: profile.name,
        videoId,
        requireDash,
        status: lastStatus,
        reason: lastReason,
      });

      if (lastStatus === 'LIVE_STREAM_OFFLINE') {
        await throwOfflineOrScheduled(targetUrl, cookieHeader, player, videoId);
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

  // Step 3: Fallback to HTML ytInitialPlayerResponse, then /embed/ and /watch?v= HTML pages
  if (htmlPlayer) {
    const fromHtml = buildExtractedStream(
      htmlPlayer,
      videoId,
      'html:ytInitialPlayerResponse',
      requireDash
    );
    if (fromHtml && (requireDash ? Boolean(fromHtml.dashManifestUrl) : Boolean(fromHtml.hlsManifestUrl))) {
      return fromHtml;
    }
  }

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
        lastPlayer = fbPlayer;
        const extracted = buildExtractedStream(fbPlayer, videoId, fb.name, requireDash);
        if (extracted && (requireDash ? Boolean(extracted.dashManifestUrl) : Boolean(extracted.hlsManifestUrl))) {
          return extracted;
        }
        lastStatus = fbPlayer.playabilityStatus?.status ?? lastStatus;
        lastReason = fbPlayer.playabilityStatus?.reason ?? lastReason;

        if (lastStatus === 'LIVE_STREAM_OFFLINE') {
          await throwOfflineOrScheduled(targetUrl, cookieHeader, fbPlayer, videoId);
        }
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

  return throwOfflineOrScheduled(targetUrl, cookieHeader, lastPlayer, videoId);
}

/**
 * Inspects a YouTube channel URL and returns a clean status object:
 * `live`, `scheduled` (with upcoming broadcasts), or `offline` (clear message).
 */
export async function inspectYouTubeChannelStatus(
  youtubeUrl: string,
  env?: Env
): Promise<ChannelStatusResult> {
  try {
    const stream = await extractYouTubeLiveStream(youtubeUrl, env);
    return {
      status: 'live',
      isLive: true,
      message: 'Transmitiendo en vivo',
      stream: {
        videoId: stream.videoId,
        title: stream.title,
        author: stream.author,
        extractor: stream.extractor,
        hlsManifestUrl: stream.hlsManifestUrl,
      },
      upcoming: [],
    };
  } catch (err) {
    if (
      err instanceof YouTubeExtractionError &&
      (err.code === 'CHANNEL_OFFLINE' || err.code === 'CHANNEL_SCHEDULED')
    ) {
      return {
        status: err.details?.status ?? (err.code === 'CHANNEL_SCHEDULED' ? 'scheduled' : 'offline'),
        isLive: false,
        message: err.message,
        scheduled: err.details?.scheduled,
        upcoming: err.details?.upcoming ?? [],
      };
    }
    throw err;
  }
}

function normalizeLiveChannelUrl(normalizedUrl: string, directVideoId: string | null): string {
  if (directVideoId) return normalizedUrl;
  try {
    const parsed = new URL(normalizedUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (
      (cleanPath.startsWith('/@') ||
        cleanPath.startsWith('/channel/') ||
        cleanPath.startsWith('/c/') ||
        cleanPath.startsWith('/user/')) &&
      !/\/(live|streams|videos|shorts|featured)$/i.test(cleanPath)
    ) {
      parsed.pathname = `${cleanPath}/live`;
      return parsed.toString();
    }
  } catch {
    // keep original
  }
  return normalizedUrl;
}

function extractActiveLiveVideoIdFromHtml(html: string, finalUrl: string): string | null {
  const fromFinal = extractDirectVideoId(finalUrl);
  if (fromFinal) return fromFinal;

  // Match <link rel="canonical" href="..."> regardless of attribute order
  const canonicalTag = html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i);
  if (canonicalTag?.[0]) {
    const hrefMatch = canonicalTag[0].match(/\bhref=["']([^"']+)["']/i);
    if (hrefMatch?.[1]) {
      const fromCanonical = extractDirectVideoId(hrefMatch[1]);
      if (fromCanonical) return fromCanonical;
    }
  }

  // Match <meta property="og:url" content="..."> regardless of attribute order
  const ogTag = html.match(/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i);
  if (ogTag?.[0]) {
    const contentMatch = ogTag[0].match(/\bcontent=["']([^"']+)["']/i);
    if (contentMatch?.[1]) {
      const fromOg = extractDirectVideoId(contentMatch[1]);
      if (fromOg) return fromOg;
    }
  }

  // Fallback: match a videoId inside ytInitialData explicitly marked with LIVE badge/style
  const liveRendererMatch = html.match(
    /"videoId":"([a-zA-Z0-9_-]{11})"[\s\S]{0,900}?(?:"style":"LIVE"|"iconType":"LIVE"|"isLive":true)/
  );
  if (liveRendererMatch?.[1]) {
    return liveRendererMatch[1];
  }

  return null;
}

/**
 * Lightweight status & videoId resolver for the clean /player/:channel embed endpoint.
 * Does NOT require HLS manifest extraction, so it works reliably even when datacenter
 * IPs are restricted from calling Innertube streaming endpoints.
 */
export async function resolveYouTubeEmbedStatus(
  youtubeUrl: string,
  env?: Env
): Promise<EmbedStatusResult> {
  const targetUrl = validateAndNormalizeYoutubeUrl(youtubeUrl);
  const directVideoId = extractDirectVideoId(targetUrl);
  const cookieHeader = buildCookieHeader(env);

  const fetchUrl = directVideoId
    ? `https://www.youtube.com/watch?v=${directVideoId}`
    : normalizeLiveChannelUrl(targetUrl, directVideoId);

  let videoId: string | null = directVideoId;
  let player: PlayerResponse | null = null;
  let html = '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const pageRes = await fetch(fetchUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept-Language': 'es-419,es;q=0.9,en;q=0.8',
        Cookie: cookieHeader,
      },
    });

    if (pageRes.ok) {
      html = await pageRes.text();
      player = parsePlayerResponseFromHtml(html);
      const fromHtml = extractActiveLiveVideoIdFromHtml(html, pageRes.url);

      const isPlayerLiveOrBroadcast = Boolean(
        player?.videoDetails?.isLive ||
          player?.videoDetails?.isLiveContent ||
          player?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow ||
          player?.streamingData?.hlsManifestUrl ||
          player?.playabilityStatus?.liveStreamability
      );

      const fromPlayer =
        directVideoId || isPlayerLiveOrBroadcast
          ? (player?.videoDetails?.videoId ??
              player?.playabilityStatus?.liveStreamability?.liveStreamabilityRenderer?.videoId ??
              null)
          : null;

      videoId = fromHtml ?? fromPlayer ?? directVideoId;
    }
  } catch {
    // Fall back to directVideoId if available
  } finally {
    clearTimeout(timer);
  }

  try {
    const playStatus = player?.playabilityStatus?.status;
    const isUpcoming = Boolean(player?.videoDetails?.isUpcoming);
    const isLiveBroadcast = Boolean(
      player?.videoDetails?.isLive ||
        player?.videoDetails?.isLiveContent ||
        player?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow ||
        player?.streamingData?.hlsManifestUrl ||
        player?.playabilityStatus?.liveStreamability
    );

    if (playStatus === 'LIVE_STREAM_OFFLINE' || isUpcoming) {
      await throwOfflineOrScheduled(targetUrl, cookieHeader, player, videoId ?? undefined);
    }

    if (!videoId) {
      const inlineUpcoming = html ? extractUpcomingFromInitialData(html) : [];
      if (inlineUpcoming.length > 0) {
        throw new YouTubeExtractionError(
          'CHANNEL_SCHEDULED',
          'Sin transmisión en vivo',
          404,
          {
            status: 'scheduled',
            scheduled: inlineUpcoming[0],
            upcoming: inlineUpcoming,
          }
        );
      }
      await throwOfflineOrScheduled(targetUrl, cookieHeader, player);
    }

    // Only reject as non-live VOD when URL was a channel (not direct video) AND videoDetails explicitly says not live
    if (!directVideoId && player?.videoDetails && !isLiveBroadcast) {
      await throwOfflineOrScheduled(targetUrl, cookieHeader, player, videoId);
    }

    return {
      status: 'live',
      isLive: true,
      message: 'En vivo',
      videoId,
      title: player?.videoDetails?.title,
      author: player?.videoDetails?.author,
      upcoming: [],
    };
  } catch (err) {
    if (
      err instanceof YouTubeExtractionError &&
      (err.code === 'CHANNEL_OFFLINE' || err.code === 'CHANNEL_SCHEDULED')
    ) {
      return {
        status: err.details?.status ?? (err.code === 'CHANNEL_SCHEDULED' ? 'scheduled' : 'offline'),
        isLive: false,
        message: err.message,
        scheduled: err.details?.scheduled,
        upcoming: err.details?.upcoming ?? [],
      };
    }
    throw err;
  }
}
