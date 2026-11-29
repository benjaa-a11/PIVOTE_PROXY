import { describe, expect, it } from 'vitest';
import {
  rewriteDashMpdManifest,
  verifyAndResolveDashTarget,
} from '../src/services/dashProxy';
import {
  isAllowedMediaUrl,
  isM3u8Url,
  rewriteM3u8Manifest,
  verifyAndDecodeHlsTarget,
} from '../src/services/hlsProxy';
import {
  extractBalancedJsonObject,
  extractDirectVideoId,
} from '../src/services/youtube';
import {
  buildWaitingSlateManifest,
  getSilentSlateTsSegment,
} from '../src/services/slateTs';
import { renderPlayerHtml } from '../src/ui/playerHtml';
import { timingSafeCompare } from '../src/utils/crypto';

describe('YouTube URL & HTML parsing', () => {
  it('extracts direct videoId from standard YouTube URLs', () => {
    expect(extractDirectVideoId('https://www.youtube.com/watch?v=jfKfPfyJRdk')).toBe('jfKfPfyJRdk');
    expect(extractDirectVideoId('https://youtu.be/jfKfPfyJRdk')).toBe('jfKfPfyJRdk');
    expect(extractDirectVideoId('https://www.youtube.com/live/jfKfPfyJRdk?feature=share')).toBe('jfKfPfyJRdk');
    expect(extractDirectVideoId('jfKfPfyJRdk')).toBe('jfKfPfyJRdk');
  });

  it('returns null for channel handle live URLs (requires HTML/redirect resolution)', () => {
    expect(extractDirectVideoId('https://www.youtube.com/@luzutv/live')).toBeNull();
  });

  it('extracts balanced ytInitialPlayerResponse JSON object safely', () => {
    const html = `
      <html><script>
        var ytInitialPlayerResponse = {"videoDetails":{"videoId":"abc12345678","title":"Luzu {EN VIVO} \\"Hoy\\""},"streamingData":{"hlsManifestUrl":"https://manifest.googlevideo.com/api/manifest/hls_playlist/id/123.m3u8"}};
        var other = {"ignored": true};
      </script></html>
    `;
    const json = extractBalancedJsonObject(html, 'var ytInitialPlayerResponse =');
    expect(json).not.toBeNull();
    const parsed = JSON.parse(json!);
    expect(parsed.videoDetails.videoId).toBe('abc12345678');
    expect(parsed.streamingData.hlsManifestUrl).toContain('manifest.googlevideo.com');
  });
});

describe('HLS Proxy security & M3U8 rewriting', () => {
  it('allows only Google/YouTube HTTPS media domains', () => {
    expect(isAllowedMediaUrl('https://manifest.googlevideo.com/api/manifest/hls_playlist/1.m3u8')).toBe(true);
    expect(isAllowedMediaUrl('https://rr3---sn-4g5e6nsz.googlevideo.com/videoplayback?id=1')).toBe(true);
    expect(isAllowedMediaUrl('http://manifest.googlevideo.com/insecure.m3u8')).toBe(false);
    expect(isAllowedMediaUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedMediaUrl('https://evil.example.com/stream.m3u8')).toBe(false);
  });

  it('rewrites playlists, segments, and URI attributes with valid HMAC signatures', async () => {
    const secret = 'test-hmac-secret';
    const workerOrigin = 'https://midominio.dev';
    const manifestUrl = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/master.m3u8';
    const rawManifest = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",URI="https://manifest.googlevideo.com/audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
      '/api/manifest/hls_variant/720p.m3u8',
    ].join('\n');

    const rewritten = await rewriteM3u8Manifest(rawManifest, manifestUrl, workerOrigin, secret);
    const lines = rewritten.split('\n');

    expect(lines[1]).toContain('https://midominio.dev/hls?u=');
    expect(lines[1]).toContain('&s=');
    expect(lines[3]).toMatch(/^https:\/\/midominio\.dev\/hls\?u=.+&s=.+$/);

    const parsedLine3 = new URL(lines[3]!);
    const decoded = await verifyAndDecodeHlsTarget(
      parsedLine3.searchParams.get('u')!,
      parsedLine3.searchParams.get('s') ?? undefined,
      secret
    );
    expect(decoded).toBe('https://manifest.googlevideo.com/api/manifest/hls_variant/720p.m3u8');

    const tampered = await verifyAndDecodeHlsTarget(
      parsedLine3.searchParams.get('u')!,
      'invalid-signature',
      secret
    );
    expect(tampered).toBeNull();
  });

  it('never treats video/mp2t or /sq/ segments as M3U8 playlists', () => {
    expect(
      isM3u8Url(
        'https://manifest.googlevideo.com/api/manifest/hls_playlist/id/1/sq/42/goap/1',
        'video/mp2t'
      )
    ).toBe(false);
    expect(
      isM3u8Url('https://manifest.googlevideo.com/api/manifest/hls_playlist/id/1/sq/42', null)
    ).toBe(false);
    expect(
      isM3u8Url(
        'https://manifest.googlevideo.com/api/manifest/hls_playlist/id/1/file/index.m3u8',
        'application/vnd.apple.mpegurl'
      )
    ).toBe(true);
  });

  it('filters audio-only and non-H264 variants when avc1 video variants exist', async () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"',
      'https://manifest.googlevideo.com/audio_only.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="av01.0.08M.08,mp4a.40.2"',
      'https://manifest.googlevideo.com/1080p_av1.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"',
      'https://manifest.googlevideo.com/720p_h264.m3u8',
    ].join('\n');

    const rewritten = await rewriteM3u8Manifest(
      master,
      'https://manifest.googlevideo.com/master.m3u8',
      'https://midominio.dev'
    );
    expect(rewritten).not.toContain('mp4a.40.2"\n');
    expect(rewritten).not.toContain('av01.0.08M.08');
    expect(rewritten).toContain('avc1.4d401f');
  });
});

describe('Waiting slate HLS & MPEG-TS', () => {
  it('generates valid 188-byte aligned MPEG-TS with monotonic PTS per seq', () => {
    const seg1 = getSilentSlateTsSegment(100);
    const seg2 = getSilentSlateTsSegment(101);
    expect(seg1.byteLength % 188).toBe(0);
    expect(seg1[0]).toBe(0x47);
    expect(seg2.byteLength).toBe(seg1.byteLength);
    // PTS bytes at offset 389..393 must differ between consecutive segments
    expect(seg1.subarray(389, 394)).not.toEqual(seg2.subarray(389, 394));
  });

  it('builds a sliding-window live manifest with 6 segments and 10s start offset', () => {
    const manifest = buildWaitingSlateManifest('https://midominio.dev');
    expect(manifest).toContain('#EXT-X-START:TIME-OFFSET=-10.0');
    expect(manifest).not.toContain('#EXT-X-ENDLIST');
    const segLines = manifest.split('\n').filter((l) => l.startsWith('https://midominio.dev/slate.ts?seq='));
    expect(segLines.length).toBe(6);
  });

  it('injects 10s live delay into live media playlists', async () => {
    const mediaPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:5',
      '#EXTINF:5.000,',
      'https://rr1.googlevideo.com/seg1.ts',
    ].join('\n');
    const rewritten = await rewriteM3u8Manifest(
      mediaPlaylist,
      'https://manifest.googlevideo.com/playlist.m3u8',
      'https://midominio.dev'
    );
    expect(rewritten).toContain('#EXT-X-START:TIME-OFFSET=-10.0');
  });
});

describe('Clean /player/:channel HTML', () => {
  const sampleChannel = {
    id: 'luzutv',
    slug: 'luzutv',
    name: 'Luzu TV',
    youtubeUrl: 'https://www.youtube.com/@luzutv/live',
    active: true,
    mode: 'proxy' as const,
  };

  it('renders pure live video with zero buttons, overscan, and captions disabled', () => {
    const html = renderPlayerHtml({
      channel: sampleChannel,
      workerOrigin: 'https://pivote-proxy.provip.workers.dev',
      status: {
        status: 'live',
        isLive: true,
        message: 'En vivo',
        videoId: 'jfKfPfyJRdk',
        upcoming: [],
      },
    });
    expect(html).toContain('videoId: VIDEO_ID');
    expect(html).toContain('"jfKfPfyJRdk"');
    expect(html).toContain('controls: 0');
    expect(html).toContain('cc_load_policy: 0');
    expect(html).toContain('autoplay: 1');
    expect(html).not.toContain('unmute-pill');
    expect(html).not.toContain('<button');
  });

  it('renders compact bottom-right corner pill when scheduled', () => {
    const html = renderPlayerHtml({
      channel: sampleChannel,
      workerOrigin: 'https://pivote-proxy.provip.workers.dev',
      status: {
        status: 'scheduled',
        isLive: false,
        message: 'Sin transmisión en vivo',
        scheduled: {
          videoId: 'jD5yL0M-5RE',
          title: '¡NOS VEMOS EL LUNES!',
          countdownText: 'Comenzará en 10 horas',
          scheduledText: '30 de noviembre a las 6:45 GMT-3',
          thumbnailUrl: 'https://i.ytimg.com/vi/jD5yL0M-5RE/maxresdefault.jpg',
          url: 'https://www.youtube.com/watch?v=jD5yL0M-5RE',
        },
        upcoming: [],
      },
    });
    expect(html).toContain('corner-pill');
    expect(html).toContain('¡NOS VEMOS EL LUNES!');
    expect(html).not.toContain('La transmisión comenzará automáticamente');
    expect(html).not.toContain('<button');
  });
});

describe('MPEG-DASH (.mpd) Clear Proxy & Rewriter', () => {
  it('rewrites Location, BaseURL, strips ContentProtection & AV1, and resolves relative sq/ segments', async () => {
    const secret = 'dash-secret';
    const workerOrigin = 'https://pivote-proxy.provip.workers.dev';
    const manifestUrl = 'https://manifest.googlevideo.com/api/manifest/dash/id/123';
    const rawMpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" minimumUpdatePeriod="PT5.000S" minBufferTime="PT1.500S">
  <Location>https://manifest.googlevideo.com/api/manifest/dash/id/123/exp/999</Location>
  <Period start="PT0.000S">
    <AdaptationSet mimeType="video/mp4">
      <ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>
      <Representation id="136" codecs="avc1.4d401f" width="1280" height="720" bandwidth="2500000">
        <BaseURL>https://rr3---sn-abc.googlevideo.com/videoplayback?id=123&amp;itag=136/</BaseURL>
        <SegmentList>
          <Initialization sourceURL="sq/0"/>
          <SegmentURL media="sq/105"/>
        </SegmentList>
      </Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="398" codecs="av01.0.05M.08" width="1280" height="720" bandwidth="1800000">
        <BaseURL>https://rr3---sn-abc.googlevideo.com/videoplayback/itag/398/</BaseURL>
      </Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="140" codecs="mp4a.40.2" bandwidth="128000">
        <BaseURL>https://rr3---sn-abc.googlevideo.com/videoplayback/itag/140/</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const rewritten = await rewriteDashMpdManifest(
      rawMpd,
      manifestUrl,
      workerOrigin,
      secret,
      'luzutv'
    );

    expect(rewritten).toContain('<Location>https://pivote-proxy.provip.workers.dev/player/luzutv.mpd</Location>');
    expect(rewritten).toContain('suggestedPresentationDelay="PT10.0S"');
    expect(rewritten).not.toContain('ContentProtection');
    expect(rewritten).not.toContain('av01.0.05M.08');
    expect(rewritten).toContain('avc1.4d401f');
    expect(rewritten).toContain('mp4a.40.2');

    const baseMatch = rewritten.match(/<BaseURL>([^<]+)<\/BaseURL>/);
    expect(baseMatch).not.toBeNull();

    // Simulate ExoPlayer resolving relative `sq/105` against the rewritten `<BaseURL>`
    const resolvedSegClientUrl = new URL('sq/105', baseMatch![1]!).toString();
    const segUrlObj = new URL(resolvedSegClientUrl);
    const parts = segUrlObj.pathname.split('/').filter(Boolean); // ['dash', sig, b64, 'sq', '105']
    expect(parts[0]).toBe('dash');

    const sig = parts[1]!;
    const b64 = parts[2]!;
    const suffix = parts.slice(3).join('/');

    const upstreamTarget = await verifyAndResolveDashTarget(sig, b64, suffix, '', secret);
    expect(upstreamTarget).toBe('https://rr3---sn-abc.googlevideo.com/videoplayback?id=123&itag=136/sq/105');
  });
});

describe('Crypto helpers', () => {
  it('compares secrets in constant time', async () => {
    expect(await timingSafeCompare('my-secret-123', 'my-secret-123')).toBe(true);
    expect(await timingSafeCompare('my-secret-123', 'my-secret-124')).toBe(false);
    expect(await timingSafeCompare('short', 'much-longer-secret')).toBe(false);
  });
});
