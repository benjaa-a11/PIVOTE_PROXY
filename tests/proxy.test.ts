import { describe, expect, it } from 'vitest';
import {
  isAllowedMediaUrl,
  rewriteM3u8Manifest,
  verifyAndDecodeHlsTarget,
} from '../src/services/hlsProxy';
import {
  extractBalancedJsonObject,
  extractDirectVideoId,
} from '../src/services/youtube';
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
});

describe('Crypto helpers', () => {
  it('compares secrets in constant time', async () => {
    expect(await timingSafeCompare('my-secret-123', 'my-secret-123')).toBe(true);
    expect(await timingSafeCompare('my-secret-123', 'my-secret-124')).toBe(false);
    expect(await timingSafeCompare('short', 'much-longer-secret')).toBe(false);
  });
});
