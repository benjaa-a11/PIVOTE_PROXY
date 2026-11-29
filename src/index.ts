import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { deleteCached, getCachedJson, putCachedJson } from './services/cache';
import {
  deleteChannel,
  getChannelByIdOrSlug,
  listChannels,
  normalizeSlug,
  upsertChannel,
} from './services/firestore';
import {
  proxyDashManifest,
  proxyDashSegment,
  verifyAndResolveDashTarget,
} from './services/dashProxy';
import {
  buildUpstreamHeaders,
  fetchWithHeaderTimeout,
  findMatchingVariantUrl,
  isM3u8Url,
  proxyHlsTarget,
  verifyAndDecodeHlsTarget,
} from './services/hlsProxy';
import { buildWaitingSlateManifest, getSilentSlateTsSegment } from './services/slateTs';
import {
  extractYouTubeLiveStream,
  inspectYouTubeChannelStatus,
  resolveYouTubeEmbedStatus,
  YouTubeExtractionError,
} from './services/youtube';
import type { ChannelRecord, EmbedStatusResult, Env, ExtractedStream, UpsertChannelInput } from './types';
import { timingSafeCompare } from './utils/crypto';
import { logger } from './utils/logger';
import { renderAdminHtml } from './ui/adminHtml';
import { renderPlayerHtml } from './ui/playerHtml';

const app = new Hono<{ Bindings: Env }>();

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Range', 'Origin', 'Accept'],
    exposeHeaders: ['Content-Length', 'Content-Range', 'Content-Type'],
  })
);

function getChannelCacheKey(origin: string, identifier: string): string {
  return `${origin}/__cache/channel/${encodeURIComponent(normalizeSlug(identifier) || identifier)}`;
}

function getStreamCacheKey(origin: string, identifier: string): string {
  return `${origin}/__cache/stream/${encodeURIComponent(normalizeSlug(identifier) || identifier)}`;
}

function getDashCacheKey(origin: string, identifier: string): string {
  return `${origin}/__cache/dash/${encodeURIComponent(normalizeSlug(identifier) || identifier)}`;
}

interface CachedOfflineStatus {
  code: 'CHANNEL_OFFLINE' | 'CHANNEL_SCHEDULED';
  message: string;
  status: 'offline' | 'scheduled';
  scheduled?: import('./types').ScheduledBroadcast;
  upcoming: import('./types').ScheduledBroadcast[];
}

function getOfflineCacheKey(origin: string, identifier: string): string {
  return `${origin}/__cache/offline/${encodeURIComponent(normalizeSlug(identifier) || identifier)}`;
}

function getEmbedCacheKey(origin: string, identifier: string): string {
  return `${origin}/__cache/embed-v2/${encodeURIComponent(normalizeSlug(identifier) || identifier)}`;
}

interface CachedEmbedEntry {
  status: EmbedStatusResult;
  fetchedAt: number;
}

async function resolveEmbedStatusWithCache(
  env: Env,
  ctx: ExecutionContext,
  origin: string,
  channel: ChannelRecord,
  forceRefresh = false
): Promise<EmbedStatusResult> {
  const cacheKey = getEmbedCacheKey(origin, channel.id);

  const refreshAndStore = async (): Promise<EmbedStatusResult> => {
    const fresh = await resolveYouTubeEmbedStatus(channel.youtubeUrl, env);
    const cacheTtlSec = fresh.isLive ? 60 : 12;
    putCachedJson(
      ctx,
      cacheKey,
      { status: fresh, fetchedAt: Date.now() } satisfies CachedEmbedEntry,
      cacheTtlSec
    );
    return fresh;
  };

  if (!forceRefresh) {
    const cached = await getCachedJson<CachedEmbedEntry>(cacheKey);
    if (cached && cached.status) {
      const ageMs = Date.now() - cached.fetchedAt;
      const freshWindowMs = cached.status.isLive ? 20000 : 10000;
      if (ageMs > freshWindowMs) {
        // Stale-While-Revalidate: return instantly (<2ms) and refresh in background
        ctx.waitUntil(refreshAndStore().catch(() => {}));
      }
      return cached.status;
    }
  }

  return refreshAndStore();
}

async function resolveChannelWithCache(
  env: Env,
  ctx: ExecutionContext,
  origin: string,
  identifier: string
): Promise<ChannelRecord | null> {
  const cacheKey = getChannelCacheKey(origin, identifier);
  const cached = await getCachedJson<ChannelRecord>(cacheKey);
  if (cached) return cached;

  const channel = await getChannelByIdOrSlug(env, identifier);
  if (channel) {
    const ttl = Number(env.CHANNEL_CACHE_TTL_SECONDS ?? '60');
    putCachedJson(ctx, cacheKey, channel, ttl);
  }
  return channel;
}

async function resolveStreamWithCache(
  env: Env,
  ctx: ExecutionContext,
  origin: string,
  channel: ChannelRecord,
  forceRefresh = false,
  requireDash = false
): Promise<{ stream: ExtractedStream; cached: boolean }> {
  const cacheKey = requireDash
    ? getDashCacheKey(origin, channel.id)
    : getStreamCacheKey(origin, channel.id);
  const offlineCacheKey = getOfflineCacheKey(origin, channel.id);

  if (!forceRefresh) {
    const cached = await getCachedJson<ExtractedStream>(cacheKey);
    if (
      cached &&
      cached.expiresAt > Date.now() &&
      (requireDash ? Boolean(cached.dashManifestUrl) : Boolean(cached.hlsManifestUrl))
    ) {
      return { stream: cached, cached: true };
    }

    const cachedOffline = await getCachedJson<CachedOfflineStatus>(offlineCacheKey);
    if (cachedOffline) {
      throw new YouTubeExtractionError(
        cachedOffline.code,
        cachedOffline.message,
        404,
        {
          status: cachedOffline.status,
          scheduled: cachedOffline.scheduled,
          upcoming: cachedOffline.upcoming,
        }
      );
    }
  }

  try {
    const stream = await extractYouTubeLiveStream(channel.youtubeUrl, env, { requireDash });
    const configuredTtl = Number(env.STREAM_CACHE_TTL_SECONDS ?? '180');
    const remainingSec = Math.max(30, Math.floor((stream.expiresAt - Date.now()) / 1000));
    const ttl = Math.min(configuredTtl, remainingSec);

    putCachedJson(ctx, cacheKey, stream, ttl);
    deleteCached(ctx, offlineCacheKey);
    return { stream, cached: false };
  } catch (err) {
    if (
      err instanceof YouTubeExtractionError &&
      (err.code === 'CHANNEL_OFFLINE' || err.code === 'CHANNEL_SCHEDULED')
    ) {
      // Cache offline/scheduled state for 25s so HLS manifest polling doesn't hammer YouTube
      putCachedJson(
        ctx,
        offlineCacheKey,
        {
          code: err.code,
          message: err.message,
          status: err.details?.status ?? (err.code === 'CHANNEL_SCHEDULED' ? 'scheduled' : 'offline'),
          scheduled: err.details?.scheduled,
          upcoming: err.details?.upcoming ?? [],
        } satisfies CachedOfflineStatus,
        25
      );
    }
    throw err;
  }
}

async function requireAdmin(
  authHeader: string | undefined,
  env: Env
): Promise<boolean> {
  if (!env.ADMIN_TOKEN) {
    return false;
  }
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return false;
  return timingSafeCompare(token, env.ADMIN_TOKEN);
}

app.get('/', (c) => {
  return c.json({
    service: 'pivote-proxy',
    status: 'ok',
    endpoints: {
      admin: '/admin',
      mpd: '/player/:channel.mpd',
      player: '/player/:channel',
      watch: '/watch/:channel',
      proxy: '/proxy/:channel',
      proxyMpd: '/proxy/:channel/manifest.mpd',
      proxyM3u8: '/proxy/:channel/master.m3u8',
      dashSegment: '/dash/:sig/:b64/*',
      hlsSegment: '/hls?u=...&s=...',
      channels: '/api/channels',
      health: '/health',
    },
  });
});

app.get('/admin', (c) => {
  return c.html(renderAdminHtml(), 200, {
    'Cache-Control': 'no-store',
  });
});

app.get('/api/admin/verify', async (c) => {
  if (!(await requireAdmin(c.req.header('Authorization'), c.env))) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }
  return c.json({ ok: true });
});

app.post('/api/admin/test-extract', async (c) => {
  if (!(await requireAdmin(c.req.header('Authorization'), c.env))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const body = await c.req.json<{ youtubeUrl?: string }>();
  if (!body.youtubeUrl) {
    return c.json({ error: '"youtubeUrl" is required' }, 400);
  }
  const statusResult = await inspectYouTubeChannelStatus(body.youtubeUrl, c.env);
  return c.json(statusResult);
});

app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    projectId: c.env.FIREBASE_PROJECT_ID,
    hasYoutubeCookies: Boolean(c.env.YOUTUBE_COOKIES?.trim()),
    timestamp: new Date().toISOString(),
  });
});

/**
 * Main proxy handler:
 * - GET /proxy/:channel
 * - GET /proxy/:channel/master.m3u8
 * Supports ?mode=proxy (default), ?mode=redirect, ?mode=json, and ?refresh=1
 */
async function handleChannelProxy(c: {
  req: { param: (name: string) => string; query: (name: string) => string | undefined; url: string; raw: Request };
  env: Env;
  executionCtx: ExecutionContext;
  json: (data: unknown, status?: number) => Response;
}): Promise<Response> {
  const rawChannel = c.req.param('channel');
  const channelId = rawChannel.replace(/\.m3u8$/i, '').trim();
  if (!channelId) {
    return c.json({ error: 'Channel identifier is required' }, 400);
  }

  const origin = new URL(c.req.url).origin;
  const forceRefresh = c.req.query('refresh') === '1';
  const requestedMode = c.req.query('mode');

  const channel = await resolveChannelWithCache(c.env, c.executionCtx, origin, channelId);
  if (!channel) {
    return c.json({ error: 'Channel not found', channel: channelId }, 404);
  }

  if (!channel.active) {
    return c.json({ error: 'Channel is disabled', channel: channel.id }, 403);
  }

  if (requestedMode === 'json') {
    try {
      const { stream, cached } = await resolveStreamWithCache(
        c.env,
        c.executionCtx,
        origin,
        channel,
        forceRefresh
      );
      return c.json({
        status: 'live',
        isLive: true,
        message: 'Transmitiendo en vivo',
        channel: {
          id: channel.id,
          slug: channel.slug,
          name: channel.name,
          youtubeUrl: channel.youtubeUrl,
          mode: channel.mode,
        },
        stream: {
          videoId: stream.videoId,
          title: stream.title,
          author: stream.author,
          isLive: stream.isLive,
          extractor: stream.extractor,
          cached,
          mpdUrl: `${origin}/player/${encodeURIComponent(channel.slug)}.mpd`,
          playerUrl: `${origin}/player/${encodeURIComponent(channel.slug)}`,
          proxyUrl: `${origin}/proxy/${encodeURIComponent(channel.slug)}/master.m3u8`,
          hlsManifestUrl: stream.hlsManifestUrl,
          dashManifestUrl: stream.dashManifestUrl,
        },
        upcoming: [],
      });
    } catch (err) {
      if (
        err instanceof YouTubeExtractionError &&
        (err.code === 'CHANNEL_OFFLINE' || err.code === 'CHANNEL_SCHEDULED')
      ) {
        return c.json({
          status: err.details?.status ?? (err.code === 'CHANNEL_SCHEDULED' ? 'scheduled' : 'offline'),
          isLive: false,
          code: err.code,
          message: err.message,
          channel: {
            id: channel.id,
            slug: channel.slug,
            name: channel.name,
            youtubeUrl: channel.youtubeUrl,
            mode: channel.mode,
          },
          scheduled: err.details?.scheduled ?? null,
          upcoming: err.details?.upcoming ?? [],
        });
      }
      throw err;
    }
  }

  let stream: ExtractedStream;
  let cached = false;

  try {
    const resolved = await resolveStreamWithCache(
      c.env,
      c.executionCtx,
      origin,
      channel,
      forceRefresh
    );
    stream = resolved.stream;
    cached = resolved.cached;
  } catch (err) {
    if (
      err instanceof YouTubeExtractionError &&
      (err.code === 'CHANNEL_OFFLINE' || err.code === 'CHANNEL_SCHEDULED')
    ) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers':
          'X-Pivote-Status, X-Pivote-Message, X-Pivote-Title, X-Pivote-Scheduled-Text, X-Pivote-Thumbnail',
        'X-Pivote-Status': err.details?.status ?? 'offline',
        'X-Pivote-Message': encodeURIComponent(err.message),
      };
      if (err.details?.scheduled) {
        headers['X-Pivote-Title'] = encodeURIComponent(err.details.scheduled.title);
        if (err.details.scheduled.scheduledText) {
          headers['X-Pivote-Scheduled-Text'] = encodeURIComponent(err.details.scheduled.scheduledText);
        }
        if (err.details.scheduled.thumbnailUrl) {
          headers['X-Pivote-Thumbnail'] = err.details.scheduled.thumbnailUrl;
        }
      }
      return new Response(buildWaitingSlateManifest(origin), {
        status: 200,
        headers,
      });
    }
    throw err;
  }

  const effectiveMode = requestedMode === 'redirect' || requestedMode === 'proxy'
    ? requestedMode
    : channel.mode;

  if (effectiveMode === 'redirect') {
    return Response.redirect(stream.hlsManifestUrl, 302);
  }

  // Proxy and rewrite the master M3U8 playlist
  let response = await proxyHlsTarget(
    c.req.raw,
    stream.hlsManifestUrl,
    origin,
    c.env,
    c.executionCtx,
    channel.slug
  );

  // If the cached manifest URL expired (403/404/410), purge cache and re-extract once
  if (cached && (response.status === 403 || response.status === 404 || response.status === 410)) {
    logger.warn('Cached manifest returned error, refreshing extraction', {
      channelId: channel.id,
      status: response.status,
    });
    deleteCached(c.executionCtx, getStreamCacheKey(origin, channel.id));
    const refreshed = await resolveStreamWithCache(c.env, c.executionCtx, origin, channel, true);
    stream = refreshed.stream;
    response = await proxyHlsTarget(
      c.req.raw,
      stream.hlsManifestUrl,
      origin,
      c.env,
      c.executionCtx,
      channel.slug
    );
  }

  return response;
}

app.get('/slate.ts', (c) => {
  const seqParam = c.req.query('seq');
  const parsedSeq = seqParam ? Number.parseInt(seqParam, 10) : 0;
  const segment = getSilentSlateTsSegment(Number.isFinite(parsedSeq) ? parsedSeq : 0);
  return new Response(segment, {
    status: 200,
    headers: {
      'Content-Type': 'video/mp2t',
      'Content-Length': String(segment.byteLength),
      'Accept-Ranges': 'none',
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
    },
  });
});

app.get('/proxy/:channel', (c) => handleChannelProxy(c));
app.get('/proxy/:channel/master.m3u8', (c) => handleChannelProxy(c));

async function handleChannelMpd(c: {
  req: { param: (name: string) => string; query: (name: string) => string | undefined; url: string };
  env: Env;
  executionCtx: ExecutionContext;
  json: (data: unknown, status?: number) => Response;
}): Promise<Response> {
  const rawChannel = c.req.param('channel');
  const channelId = rawChannel.replace(/\.(mpd|xml)$/i, '').trim();
  if (!channelId) {
    return c.json({ error: 'Channel identifier is required' }, 400);
  }

  const origin = new URL(c.req.url).origin;
  const forceRefresh = c.req.query('refresh') === '1';

  const channel = await resolveChannelWithCache(c.env, c.executionCtx, origin, channelId);
  if (!channel) {
    return c.json({ error: 'Channel not found', channel: channelId }, 404);
  }
  if (!channel.active) {
    return c.json({ error: 'Channel is disabled', channel: channel.id }, 403);
  }

  let stream: ExtractedStream;
  let cached = false;

  try {
    const resolved = await resolveStreamWithCache(
      c.env,
      c.executionCtx,
      origin,
      channel,
      forceRefresh,
      true
    );
    stream = resolved.stream;
    cached = resolved.cached;
  } catch (err) {
    if (
      err instanceof YouTubeExtractionError &&
      (err.code === 'CHANNEL_OFFLINE' || err.code === 'CHANNEL_SCHEDULED')
    ) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers':
          'X-Pivote-Status, X-Pivote-Message, X-Pivote-Title, X-Pivote-Scheduled-Text, X-Pivote-Thumbnail',
        'X-Pivote-Status': err.details?.status ?? 'offline',
        'X-Pivote-Message': encodeURIComponent(err.message),
      };
      if (err.details?.scheduled) {
        headers['X-Pivote-Title'] = encodeURIComponent(err.details.scheduled.title);
        if (err.details.scheduled.scheduledText) {
          headers['X-Pivote-Scheduled-Text'] = encodeURIComponent(
            err.details.scheduled.scheduledText
          );
        }
        if (err.details.scheduled.thumbnailUrl) {
          headers['X-Pivote-Thumbnail'] = err.details.scheduled.thumbnailUrl;
        }
      }
      return new Response(
        JSON.stringify({
          status: err.details?.status ?? 'offline',
          isLive: false,
          code: err.code,
          message: err.message,
          scheduled: err.details?.scheduled ?? null,
          upcoming: err.details?.upcoming ?? [],
        }),
        { status: 503, headers }
      );
    }
    throw err;
  }

  if (!stream.dashManifestUrl) {
    return c.json({ error: 'DASH manifest not available for this broadcast' }, 502);
  }

  let response = await proxyDashManifest(
    stream.dashManifestUrl,
    origin,
    c.env,
    channel.slug
  );

  // Auto-renew expired DASH manifest URL if cached token returned 403/404/410
  if (cached && (response.status === 403 || response.status === 404 || response.status === 410)) {
    logger.warn('Cached DASH manifest expired, renewing extraction', {
      channelId: channel.id,
      status: response.status,
    });
    deleteCached(c.executionCtx, getDashCacheKey(origin, channel.id));
    const refreshed = await resolveStreamWithCache(
      c.env,
      c.executionCtx,
      origin,
      channel,
      true,
      true
    );
    if (refreshed.stream.dashManifestUrl) {
      response = await proxyDashManifest(
        refreshed.stream.dashManifestUrl,
        origin,
        c.env,
        channel.slug
      );
    }
  }

  return response;
}

app.get('/proxy/:channel/manifest.mpd', (c) => handleChannelMpd(c));
app.get('/mpd/:channel', (c) => handleChannelMpd(c));

async function handleCleanPlayer(c: {
  req: { param: (name: string) => string; query: (name: string) => string | undefined; url: string };
  env: Env;
  executionCtx: ExecutionContext;
  json: (data: unknown, status?: number) => Response;
}): Promise<Response> {
  const rawChannel = c.req.param('channel');
  if (/\.mpd$/i.test(rawChannel) || c.req.query('format') === 'mpd') {
    return handleChannelMpd(c);
  }
  const channelId = rawChannel.replace(/\.html$/i, '').trim();
  if (!channelId) {
    return c.json({ error: 'Channel identifier is required' }, 400);
  }

  const origin = new URL(c.req.url).origin;
  const forceRefresh = c.req.query('refresh') === '1';
  const isCheck = c.req.query('check') === '1';
  const startMuted = c.req.query('mute') === '1';

  const channel = await resolveChannelWithCache(c.env, c.executionCtx, origin, channelId);
  if (!channel) {
    return c.json({ error: 'Channel not found', channel: channelId }, 404);
  }
  if (!channel.active) {
    return c.json({ error: 'Channel is disabled', channel: channel.id }, 403);
  }

  const status = await resolveEmbedStatusWithCache(
    c.env,
    c.executionCtx,
    origin,
    channel,
    forceRefresh
  );

  if (isCheck) {
    return c.json(status);
  }

  const html = renderPlayerHtml({
    channel,
    status,
    workerOrigin: origin,
    startMuted,
  });

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

app.get('/player/:channel', (c) => handleCleanPlayer(c));
app.get('/watch/:channel', (c) => handleCleanPlayer(c));

/**
 * MPEG-DASH (.mpd) fMP4 initialization & media segment proxy endpoint.
 */
async function handleDashSegmentRoute(c: {
  req: { param: (name: string) => string; url: string; raw: Request };
  env: Env;
  executionCtx: ExecutionContext;
  json: (data: unknown, status?: number) => Response;
}): Promise<Response> {
  const sig = c.req.param('sig');
  const b64 = c.req.param('b64');
  const parsedUrl = new URL(c.req.url);
  const prefix = `/dash/${sig}/${b64}`;
  const suffixPath = parsedUrl.pathname.startsWith(prefix)
    ? parsedUrl.pathname.slice(prefix.length)
    : '';

  const targetUrl = await verifyAndResolveDashTarget(
    sig,
    b64,
    suffixPath,
    parsedUrl.search,
    c.env.PROXY_SIGNING_SECRET
  );

  if (!targetUrl) {
    return c.json({ error: 'Invalid or unauthorized DASH segment target' }, 403);
  }

  return proxyDashSegment(c.req.raw, targetUrl, c.executionCtx);
}

app.on(['GET', 'HEAD'], '/dash/:sig/:b64', (c) => handleDashSegmentRoute(c));
app.on(['GET', 'HEAD'], '/dash/:sig/:b64/*', (c) => handleDashSegmentRoute(c));

/**
 * HLS segment and sub-playlist proxy endpoint.
 */
app.get('/hls', async (c) => {
  const encodedUrl = c.req.query('u');
  const signature = c.req.query('s');
  const channelSlug = c.req.query('c');

  if (!encodedUrl) {
    return c.json({ error: 'Missing target parameter "u"' }, 400);
  }

  const targetUrl = await verifyAndDecodeHlsTarget(
    encodedUrl,
    signature,
    c.env.PROXY_SIGNING_SECRET
  );

  if (!targetUrl) {
    return c.json({ error: 'Invalid or unauthorized HLS target' }, 403);
  }

  const origin = new URL(c.req.url).origin;
  const response = await proxyHlsTarget(
    c.req.raw,
    targetUrl,
    origin,
    c.env,
    c.executionCtx,
    channelSlug
  );

  // Auto-renew expired YouTube/GoogleVideo variant playlist tokens mid-stream
  if (
    channelSlug &&
    isM3u8Url(targetUrl) &&
    (response.status === 403 || response.status === 404 || response.status === 410)
  ) {
    logger.warn('Variant playlist expired mid-stream, renewing token', {
      channelSlug,
      status: response.status,
    });

    const channel = await resolveChannelWithCache(c.env, c.executionCtx, origin, channelSlug);
    if (channel && channel.active) {
      deleteCached(c.executionCtx, getStreamCacheKey(origin, channel.id));
      deleteCached(c.executionCtx, getOfflineCacheKey(origin, channel.id));

      try {
        const { stream } = await resolveStreamWithCache(
          c.env,
          c.executionCtx,
          origin,
          channel,
          true
        );

        const masterRes = await fetchWithHeaderTimeout(stream.hlsManifestUrl, {
          method: 'GET',
          headers: buildUpstreamHeaders(stream.hlsManifestUrl, null),
        });

        if (masterRes.ok) {
          const masterText = await masterRes.text();
          const finalMasterUrl = masterRes.url || stream.hlsManifestUrl;
          const freshVariantUrl = findMatchingVariantUrl(masterText, finalMasterUrl, targetUrl);
          if (freshVariantUrl) {
            return proxyHlsTarget(
              c.req.raw,
              freshVariantUrl,
              origin,
              c.env,
              c.executionCtx,
              channel.slug
            );
          }
        }
      } catch (err) {
        if (
          err instanceof YouTubeExtractionError &&
          (err.code === 'CHANNEL_OFFLINE' || err.code === 'CHANNEL_SCHEDULED')
        ) {
          return new Response(buildWaitingSlateManifest(origin), {
            status: 200,
            headers: {
              'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
              'Cache-Control': 'no-cache, no-store, must-revalidate',
              'Access-Control-Allow-Origin': '*',
            },
          });
        }
      }
    }
  }

  return response;
});

/**
 * List channels from Firestore (for Pivote App directory).
 */
app.get('/api/channels', async (c) => {
  const channels = await listChannels(c.env);
  const origin = new URL(c.req.url).origin;

  return c.json({
    count: channels.length,
    channels: channels.map((ch) => ({
      ...ch,
      mpdUrl: `${origin}/player/${encodeURIComponent(ch.slug)}.mpd`,
      clearKeys: null,
      playerUrl: `${origin}/player/${encodeURIComponent(ch.slug)}`,
      proxyUrl: `${origin}/proxy/${encodeURIComponent(ch.slug)}/master.m3u8`,
    })),
  });
});

app.get('/api/channels/:id', async (c) => {
  const id = c.req.param('id');
  const channel = await getChannelByIdOrSlug(c.env, id);
  if (!channel) {
    return c.json({ error: 'Channel not found' }, 404);
  }

  const origin = new URL(c.req.url).origin;
  return c.json({
    ...channel,
    mpdUrl: `${origin}/player/${encodeURIComponent(channel.slug)}.mpd`,
    clearKeys: null,
    playerUrl: `${origin}/player/${encodeURIComponent(channel.slug)}`,
    proxyUrl: `${origin}/proxy/${encodeURIComponent(channel.slug)}/master.m3u8`,
  });
});

app.post('/api/channels', async (c) => {
  if (!(await requireAdmin(c.req.header('Authorization'), c.env))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const body = await c.req.json<UpsertChannelInput>();
  if (!body.name || !body.youtubeUrl) {
    return c.json({ error: '"name" and "youtubeUrl" are required' }, 400);
  }

  const saved = await upsertChannel(c.env, body);
  const origin = new URL(c.req.url).origin;
  deleteCached(c.executionCtx, getChannelCacheKey(origin, saved.id));
  deleteCached(c.executionCtx, getStreamCacheKey(origin, saved.id));
  deleteCached(c.executionCtx, getDashCacheKey(origin, saved.id));
  deleteCached(c.executionCtx, getOfflineCacheKey(origin, saved.id));
  deleteCached(c.executionCtx, getEmbedCacheKey(origin, saved.id));

  return c.json(
    {
      ...saved,
      mpdUrl: `${origin}/player/${encodeURIComponent(saved.slug)}.mpd`,
      clearKeys: null,
      playerUrl: `${origin}/player/${encodeURIComponent(saved.slug)}`,
      proxyUrl: `${origin}/proxy/${encodeURIComponent(saved.slug)}/master.m3u8`,
    },
    201
  );
});

app.put('/api/channels/:id', async (c) => {
  if (!(await requireAdmin(c.req.header('Authorization'), c.env))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const id = c.req.param('id');
  const body = await c.req.json<UpsertChannelInput>();
  if (!body.name || !body.youtubeUrl) {
    return c.json({ error: '"name" and "youtubeUrl" are required' }, 400);
  }

  const saved = await upsertChannel(c.env, { ...body, id });
  const origin = new URL(c.req.url).origin;
  deleteCached(c.executionCtx, getChannelCacheKey(origin, id));
  deleteCached(c.executionCtx, getStreamCacheKey(origin, id));
  deleteCached(c.executionCtx, getDashCacheKey(origin, id));
  deleteCached(c.executionCtx, getOfflineCacheKey(origin, id));
  deleteCached(c.executionCtx, getEmbedCacheKey(origin, id));

  return c.json({
    ...saved,
    mpdUrl: `${origin}/player/${encodeURIComponent(saved.slug)}.mpd`,
    clearKeys: null,
    playerUrl: `${origin}/player/${encodeURIComponent(saved.slug)}`,
    proxyUrl: `${origin}/proxy/${encodeURIComponent(saved.slug)}/master.m3u8`,
  });
});

app.delete('/api/channels/:id', async (c) => {
  if (!(await requireAdmin(c.req.header('Authorization'), c.env))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const id = c.req.param('id');
  await deleteChannel(c.env, id);

  const origin = new URL(c.req.url).origin;
  deleteCached(c.executionCtx, getChannelCacheKey(origin, id));
  deleteCached(c.executionCtx, getStreamCacheKey(origin, id));
  deleteCached(c.executionCtx, getDashCacheKey(origin, id));
  deleteCached(c.executionCtx, getOfflineCacheKey(origin, id));
  deleteCached(c.executionCtx, getEmbedCacheKey(origin, id));

  return c.json({ deleted: true, id });
});

app.onError((err, c) => {
  if (err instanceof YouTubeExtractionError) {
    logger.warn('YouTube extraction error', {
      code: err.code,
      message: err.message,
      path: new URL(c.req.url).pathname,
    });
    return c.json(
      {
        error: err.message,
        message: err.message,
        code: err.code,
        status: err.details?.status,
        scheduled: err.details?.scheduled,
        upcoming: err.details?.upcoming ?? [],
      },
      err.statusCode as 400 | 404 | 502 | 503
    );
  }

  const message = err instanceof Error ? err.message : 'Unknown error';
  logger.error('Unhandled worker error', {
    error: message,
    path: new URL(c.req.url).pathname,
  });

  if (message.includes('Firestore') || message.includes('FIREBASE_SERVICE_ACCOUNT_JSON') || message.includes('Google OAuth')) {
    return c.json({ error: message }, 502);
  }

  return c.json({ error: 'Internal server error' }, 500);
});

export default app;
