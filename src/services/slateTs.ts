/**
 * Generates a valid, spec-compliant MPEG-TS (188-byte packets) silent AAC audio segment
 * and an infinite live HLS manifest so HLS players (ExoPlayer, AVPlayer, hls.js, media_kit)
 * never crash with 404/JSON errors when a channel is offline or scheduled,
 * and seamlessly poll until the live stream starts.
 *
 * KEY DESIGN: The manifest acts as a proper HLS Live playlist (no #EXT-X-ENDLIST).
 * - Uses #EXT-X-MEDIA-SEQUENCE based on wall-clock time so each fetch returns "new" segments
 * - Includes 6 segments × 2s = 12 seconds of buffer (the user requested ~10s delay)
 * - The /slate.ts endpoint always returns the same silent AAC bytes (immutable, cached 24h)
 * - The manifest is served with no-cache so the player always re-fetches it
 * - On re-fetch, the player sees incremented MEDIA-SEQUENCE → thinks segments are new → keeps playing
 * - When the channel goes live, the next /proxy/:channel/master.m3u8 fetch returns the real live manifest
 */

function crc32Mpeg(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= (data[i]! << 24) >>> 0;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x80000000) {
        crc = ((crc << 1) ^ 0x04c11db7) >>> 0;
      } else {
        crc = (crc << 1) >>> 0;
      }
    }
  }
  return crc >>> 0;
}

function makeTsPacket(pid: number, payloadUnitStart: boolean, continuity: number, payload: Uint8Array): Uint8Array {
  const pkt = new Uint8Array(188);
  pkt.fill(0xff);
  pkt[0] = 0x47;
  pkt[1] = (payloadUnitStart ? 0x40 : 0x00) | ((pid >> 8) & 0x1f);
  pkt[2] = pid & 0xff;
  pkt[3] = 0x10 | (continuity & 0x0f);
  pkt.set(payload.subarray(0, 184), 4);
  return pkt;
}

function buildPatPacket(): Uint8Array {
  const section = new Uint8Array([
    0x00, // pointer field
    0x00, // table_id = PAT
    0xb0, 0x0d, // section_syntax_indicator + length 13
    0x00, 0x01, // transport_stream_id
    0xc1, // version 0, current_next = 1
    0x00, 0x00, // section_number, last_section_number
    0x00, 0x01, // program_number = 1
    0xf0, 0x00, // PMT PID = 0x1000
  ]);
  const crc = crc32Mpeg(section.subarray(1));
  const full = new Uint8Array(section.length + 4);
  full.set(section);
  full[section.length] = (crc >>> 24) & 0xff;
  full[section.length + 1] = (crc >>> 16) & 0xff;
  full[section.length + 2] = (crc >>> 8) & 0xff;
  full[section.length + 3] = crc & 0xff;
  return makeTsPacket(0x0000, true, 0, full);
}

function buildPmtPacket(): Uint8Array {
  const section = new Uint8Array([
    0x00, // pointer field
    0x02, // table_id = PMT
    0xb0, 0x12, // section_syntax_indicator + length 18
    0x00, 0x01, // program_number = 1
    0xc1, // version 0, current_next = 1
    0x00, 0x00, // section_number, last_section_number
    0xe1, 0x01, // PCR PID = 0x0101
    0xf0, 0x00, // program_info_length = 0
    0x0f, // stream_type = 0x0F (ADTS AAC)
    0xe1, 0x01, // elementary_PID = 0x0101
    0xf0, 0x00, // ES_info_length = 0
  ]);
  const crc = crc32Mpeg(section.subarray(1));
  const full = new Uint8Array(section.length + 4);
  full.set(section);
  full[section.length] = (crc >>> 24) & 0xff;
  full[section.length + 1] = (crc >>> 16) & 0xff;
  full[section.length + 2] = (crc >>> 8) & 0xff;
  full[section.length + 3] = crc & 0xff;
  return makeTsPacket(0x1000, true, 0, full);
}

// 1 silent AAC-LC ADTS frame at 44100 Hz, stereo (23.2ms per frame, 13 bytes)
const SILENT_ADTS_FRAME = new Uint8Array([
  0xff, 0xf1, 0x50, 0x80, 0x01, 0xbf, 0xfc,
  0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c,
]);

let cachedSilentSegment: Uint8Array | null = null;
const PTS_OFFSET = 389; // Packet 2 (376) + TS header (4) + PES header before PTS (9)
const PTS_MODULO = 40000;

function writePts(buf: Uint8Array, offset: number, pts: number): void {
  buf[offset] = ((Math.floor(pts / 536870912) & 0x07) << 1) | 0x21;
  buf[offset + 1] = Math.floor(pts / 4194304) & 0xff;
  buf[offset + 2] = (Math.floor(pts / 16384) & 0xfe) | 0x01;
  buf[offset + 3] = Math.floor(pts / 128) & 0xff;
  buf[offset + 4] = ((pts & 0x7f) << 1) | 0x01;
}

/**
 * Returns a ~2-second silent AAC MPEG-TS segment (template cached in isolate memory)
 * with monotonic PTS derived from `seq` so HLS players never stall on duplicate timestamps.
 */
export function getSilentSlateTsSegment(seq = 0): Uint8Array {
  if (!cachedSilentSegment) {
    const pat = buildPatPacket();
    const pmt = buildPmtPacket();

    // ~86 frames = ~2.0 seconds of silent AAC audio
    const frameCount = 86;
    const audioPayload = new Uint8Array(frameCount * SILENT_ADTS_FRAME.length);
    for (let i = 0; i < frameCount; i++) {
      audioPayload.set(SILENT_ADTS_FRAME, i * SILENT_ADTS_FRAME.length);
    }

    // Wrap in PES packet (stream_id 0xC0)
    const pesHeader = new Uint8Array([
      0x00, 0x00, 0x01, 0xc0, // PES start code + audio stream
      0x00, 0x00, // PES packet length (filled below)
      0x80, 0x80, 0x05, // PTS flag
      0x21, 0x00, 0x01, 0x00, 0x01, // 5-byte PTS placeholder
    ]);
    writePts(pesHeader, 9, 90000);
    const pesLength = 3 + 5 + audioPayload.length;
    pesHeader[4] = (pesLength >> 8) & 0xff;
    pesHeader[5] = pesLength & 0xff;

    const pes = new Uint8Array(pesHeader.length + audioPayload.length);
    pes.set(pesHeader);
    pes.set(audioPayload, pesHeader.length);

    const packets: Uint8Array[] = [pat, pmt];
    let offset = 0;
    let cc = 0;
    while (offset < pes.length) {
      const isStart = offset === 0;
      const chunk = pes.subarray(offset, offset + 184);
      const pkt = new Uint8Array(188);
      pkt[0] = 0x47;
      pkt[1] = (isStart ? 0x40 : 0x00) | 0x01;
      pkt[2] = 0x01;

      if (chunk.length < 184) {
        // Adaptation field padding to keep exact 188-byte alignment
        const padLen = 184 - chunk.length;
        pkt[3] = 0x30 | (cc & 0x0f);
        pkt[4] = padLen - 1;
        if (padLen > 1) {
          pkt[5] = 0x00;
          pkt.fill(0xff, 6, 4 + padLen);
        }
        pkt.set(chunk, 4 + padLen);
      } else {
        pkt[3] = 0x10 | (cc & 0x0f);
        pkt.set(chunk, 4);
      }

      packets.push(pkt);
      offset += chunk.length;
      cc = (cc + 1) & 0x0f;
    }

    const total = new Uint8Array(packets.length * 188);
    for (let i = 0; i < packets.length; i++) {
      total.set(packets[i]!, i * 188);
    }
    cachedSilentSegment = total;
  }

  if (!seq) return cachedSilentSegment;

  const localSeq = ((seq % PTS_MODULO) + PTS_MODULO) % PTS_MODULO;
  const pts = 90000 + localSeq * 180000;
  const copy = new Uint8Array(cachedSilentSegment);
  writePts(copy, PTS_OFFSET, pts);
  return copy;
}

/**
 * Segment duration in seconds for the waiting slate.
 * 2 seconds per segment keeps the manifest lightweight.
 */
const SEGMENT_DURATION = 2;

/**
 * Number of segments in the sliding window.
 * 6 segments × 2s = 12 seconds of buffer — fulfils the user's ~10s delay request.
 * This gives the player plenty of runway before it needs to re-fetch the manifest.
 */
const SEGMENT_COUNT = 6;

/**
 * Builds a spec-compliant HLS Live sliding-window manifest for waiting/offline channels.
 *
 * How it works:
 * 1. #EXT-X-MEDIA-SEQUENCE is derived from wall-clock time: Math.floor(now / (SEGMENT_DURATION * 1000))
 *    This means every 2 seconds the "oldest" segment in the window slides forward.
 * 2. The player fetches the manifest, sees 6 segments, starts playing.
 * 3. After ~2s the player re-fetches the manifest (HLS spec: poll every TARGETDURATION).
 *    The new manifest has MEDIA-SEQUENCE incremented by 1 and contains 1 new segment at the end.
 * 4. The player sees the new segment, downloads /slate.ts?seq=<N> (which always returns
 *    the same immutable silent audio bytes), and keeps playing indefinitely.
 * 5. No #EXT-X-ENDLIST → the player never thinks the stream ended.
 * 6. When the channel goes live, the proxy endpoint returns the real YouTube HLS manifest
 *    instead of this slate. The player seamlessly picks up the real stream.
 *
 * @param workerOrigin - e.g. "https://pivote-proxy.provip.workers.dev"
 * @returns A valid HLS manifest string
 */
export function buildWaitingSlateManifest(workerOrigin: string): string {
  // Base sequence derived from wall-clock time (increments by 1 every SEGMENT_DURATION seconds)
  const nowMs = Date.now();
  const baseSeq = Math.floor(nowMs / (SEGMENT_DURATION * 1000));

  // The first segment in our window starts SEGMENT_COUNT segments behind the "live edge"
  const firstSeq = baseSeq - SEGMENT_COUNT + 1;

  const segUrl = `${workerOrigin}/slate.ts`;

  const lines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${SEGMENT_DURATION}`,
    `#EXT-X-MEDIA-SEQUENCE:${firstSeq}`,
    '#EXT-X-START:TIME-OFFSET=-10.0',
    // No #EXT-X-ENDLIST — this is a live stream
  ];

  for (let i = 0; i < SEGMENT_COUNT; i++) {
    const seq = firstSeq + i;
    if (i > 0 && seq % PTS_MODULO === 0) {
      lines.push('#EXT-X-DISCONTINUITY');
    }
    lines.push(`#EXTINF:${SEGMENT_DURATION}.000,`);
    lines.push(`${segUrl}?seq=${seq}`);
  }

  return lines.join('\n');
}
