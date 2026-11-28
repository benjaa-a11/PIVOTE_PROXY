/**
 * Generates a valid, spec-compliant MPEG-TS (188-byte packets) silent AAC audio segment
 * so HLS players (ExoPlayer, AVPlayer, hls.js, media_kit) never crash with 404/JSON errors
 * when a channel is offline or scheduled, and seamlessly poll until the live stream starts.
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

/**
 * Returns a ~2-second silent AAC MPEG-TS segment (cached in isolate memory).
 */
export function getSilentSlateTsSegment(): Uint8Array {
  if (cachedSilentSegment) return cachedSilentSegment;

  const pat = buildPatPacket();
  const pmt = buildPmtPacket();

  // ~86 frames = ~2.0 seconds of silent AAC audio
  const frameCount = 86;
  const audioPayload = new Uint8Array(frameCount * SILENT_ADTS_FRAME.length);
  for (let i = 0; i < frameCount; i++) {
    audioPayload.set(SILENT_ADTS_FRAME, i * SILENT_ADTS_FRAME.length);
  }

  // Wrap in PES packet (stream_id 0xC0)
  const pts = 90000; // 1s PTS
  const pesHeader = new Uint8Array([
    0x00, 0x00, 0x01, 0xc0, // PES start code + audio stream
    0x00, 0x00, // PES packet length (0 = unbounded/valid for TS? better exact for audio)
    0x80, 0x80, 0x05, // PTS flag
    0x21,
    ((pts >> 29) & 0x0e) | 0x01,
    (pts >> 22) & 0xff,
    ((pts >> 14) & 0xfe) | 0x01,
    (pts >> 7) & 0xff,
    ((pts << 1) & 0xfe) | 0x01,
  ]);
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
  return total;
}

export function buildWaitingSlateManifest(workerOrigin: string): string {
  const mediaSeq = Math.floor(Date.now() / 2000);
  const segUrl = `${workerOrigin}/slate.ts`;
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:3',
    `#EXT-X-MEDIA-SEQUENCE:${mediaSeq}`,
    '#EXTINF:2.000,',
    `${segUrl}?seq=${mediaSeq}`,
    '#EXTINF:2.000,',
    `${segUrl}?seq=${mediaSeq + 1}`,
  ].join('\n');
}
