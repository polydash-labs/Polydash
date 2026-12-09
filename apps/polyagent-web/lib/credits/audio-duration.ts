/**
 * Server-side audio duration probe for hosted speech-to-text.
 *
 * The client reports how long its recording is (durationSeconds,
 * measured from the MediaRecorder session), but billing must not
 * trust that number: a modified client could under-report and
 * underpay. OpenAI's transcription response carries no duration and
 * no usage object, so the only ground truth is the audio itself.
 * This module measures the duration from the uploaded bytes — the
 * container metadata and, where the metadata lies, the frames —
 * with no dependency and no external binary (no ffprobe on the
 * server). It covers exactly the mime types the transcribe proxy
 * accepts (see lib/credits/voice-image.ts AUDIO_MIME_TYPES):
 *
 *   WAV  — RIFF fmt + data chunks: data bytes / byte rate.
 *   MP3  — Xing/Info header frame count when present, else a walk
 *          over MPEG frame headers summing samples per frame.
 *   MP4  — mvhd timescale/duration, else the audio track's mdhd.
 *   Ogg  — last page granule position / sample rate (Opus is
 *          always 48 kHz; Vorbis reads its id header).
 *   WebM — the frames themselves: the latest cluster timestamp
 *          plus the last block's duration. The Segment Duration
 *          element is only a fallback — MediaRecorder files are
 *          known to carry a wrong or missing Duration, so the
 *          frames win whenever they parse.
 *
 * A probe that cannot read the audio returns null, and the caller
 * fails closed (400, nothing reserved, OpenAI never called). The
 * verified duration is what billing uses; the reported duration
 * only has to agree with it within tolerance — encoder padding and
 * recorder start-up lag make the two differ by a little on honest
 * clients, so the tolerance is max(2 s, 10% of the verified
 * length). Anything further apart is a mismatch and fails closed.
 */

/** Longest single transcription the proxy will bill: 10 minutes. */
export const MAX_AUDIO_SECONDS = 600;
/** Flat tolerance for honest encoder/recorder drift, in seconds. */
export const DURATION_TOLERANCE_SECONDS = 2;
/** Proportional tolerance for honest encoder/recorder drift. */
export const DURATION_TOLERANCE_FRACTION = 0.1;

function toleranceSeconds(verifiedSeconds: number): number {
  return Math.max(DURATION_TOLERANCE_SECONDS, verifiedSeconds * DURATION_TOLERANCE_FRACTION);
}

function sane(seconds: number): number | null {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) return null;
  return seconds;
}

/** Measure the audio's length in seconds from its own bytes, or null when it cannot be read. */
export function probeAudioDuration(bytes: Uint8Array, mimeType: string): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (mimeType) {
    case "audio/wav":
    case "audio/x-wav":
      return probeWav(view);
    case "audio/mpeg":
      return probeMp3(view);
    case "audio/mp4":
      return probeMp4(view);
    case "audio/ogg":
      return probeOgg(view);
    case "audio/webm":
      return probeWebm(view);
    default:
      return null;
  }
}

export type VerifiedDuration = { durationSeconds: number } | { error: string };

/**
 * Check the client's reported length against the audio itself.
 * Returns the verified length (what billing uses) or a plain-language
 * error. Fails closed: unmeasurable audio, audio over the limit, and
 * any mismatch beyond tolerance are all errors, never a billed guess.
 */
export function verifyAudioDuration(
  bytes: Uint8Array,
  mimeType: string,
  reportedSeconds: number,
  maxSeconds: number = MAX_AUDIO_SECONDS,
): VerifiedDuration {
  const verified = probeAudioDuration(bytes, mimeType);
  if (verified == null) {
    return { error: "The server could not measure how long this recording is. Record it again and retry — nothing was charged." };
  }
  if (verified < 1) {
    return { error: "That recording is too short to transcribe." };
  }
  if (verified > maxSeconds) {
    return { error: `That recording is longer than ${Math.floor(maxSeconds / 60)} minutes. Record a shorter clip.` };
  }
  if (Math.abs(verified - reportedSeconds) > toleranceSeconds(verified)) {
    return {
      error:
        `The recording is ${verified.toFixed(1)} seconds long but the request said ${reportedSeconds} seconds. ` +
        "Record it again and retry — nothing was charged.",
    };
  }
  return { durationSeconds: verified };
}

/* ------------------------------------------------------------------ */
/* WAV                                                                 */
/* ------------------------------------------------------------------ */

function ascii(view: DataView, offset: number, length: number): string {
  let text = "";
  for (let i = 0; i < length; i += 1) text += String.fromCharCode(view.getUint8(offset + i));
  return text;
}

function probeWav(view: DataView): number | null {
  if (view.byteLength < 44) return null;
  if (ascii(view, 0, 4) !== "RIFF" || ascii(view, 8, 4) !== "WAVE") return null;
  let offset = 12;
  let sampleRate = 0;
  let byteRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let dataBytes = 0;
  let sawFmt = false;
  let sawData = false;
  while (offset + 8 <= view.byteLength) {
    const id = ascii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > view.byteLength && id !== "data") break;
    if (id === "fmt " && size >= 16) {
      sampleRate = view.getUint32(start + 4, true);
      byteRate = view.getUint32(start + 8, true);
      channels = view.getUint16(start + 2, true);
      bitsPerSample = view.getUint16(start + 14, true);
      sawFmt = true;
    } else if (id === "data") {
      dataBytes = Math.min(size, view.byteLength - start);
      sawData = true;
      break;
    }
    offset = start + size + (size % 2);
  }
  if (!sawFmt || !sawData || sampleRate <= 0 || channels <= 0) return null;
  const rate = byteRate > 0 ? byteRate : sampleRate * channels * (bitsPerSample / 8);
  if (rate <= 0) return null;
  return sane(dataBytes / rate);
}

/* ------------------------------------------------------------------ */
/* MP3                                                                 */
/* ------------------------------------------------------------------ */

const MP3_BITRATES: Record<number, Record<number, number[]>> = {
  // MPEG version -> layer -> bitrate table (index 1..14), kbps.
  1: {
    1: [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    2: [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    3: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  },
  2: {
    1: [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    2: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    3: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  },
};
MP3_BITRATES[2.5] = MP3_BITRATES[2];

const MP3_SAMPLE_RATES: Record<number, number[]> = {
  1: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  2.5: [11025, 12000, 8000],
};

interface Mp3Frame {
  version: number;
  layer: number;
  bitrateKbps: number;
  sampleRate: number;
  padding: number;
  channels: number;
  frameLength: number;
  samplesPerFrame: number;
}

function parseMp3Frame(view: DataView, offset: number): Mp3Frame | null {
  if (offset + 4 > view.byteLength) return null;
  const b0 = view.getUint8(offset);
  const b1 = view.getUint8(offset + 1);
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const versionBits = (b1 >> 3) & 0x03;
  const layerBits = (b1 >> 1) & 0x03;
  if (versionBits === 1 || layerBits === 0) return null;
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5;
  const layer = layerBits === 3 ? 1 : layerBits === 2 ? 2 : 3;
  const b2 = view.getUint8(offset + 2);
  const bitrateIndex = (b2 >> 4) & 0x0f;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  const padding = (b2 >> 1) & 0x01;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return null;
  const bitrateKbps = MP3_BITRATES[version]?.[layer]?.[bitrateIndex - 1];
  const sampleRate = MP3_SAMPLE_RATES[version]?.[sampleRateIndex];
  if (!bitrateKbps || !sampleRate) return null;
  const channels = ((view.getUint8(offset + 3) >> 6) & 0x03) === 3 ? 1 : 2;
  let frameLength: number;
  let samplesPerFrame: number;
  if (layer === 1) {
    frameLength = Math.floor((12 * bitrateKbps * 1000) / sampleRate + padding) * 4;
    samplesPerFrame = 384;
  } else if (layer === 2 || (layer === 3 && version === 1)) {
    frameLength = Math.floor((144 * bitrateKbps * 1000) / sampleRate) + padding;
    samplesPerFrame = 1152;
  } else {
    frameLength = Math.floor((72 * bitrateKbps * 1000) / sampleRate) + padding;
    samplesPerFrame = 576;
  }
  if (frameLength < 4) return null;
  return { version, layer, bitrateKbps, sampleRate, padding, channels, frameLength, samplesPerFrame };
}

function probeMp3(view: DataView): number | null {
  let offset = 0;
  // Skip an ID3v2 tag (10-byte header, synchsafe size; +10 footer when flagged).
  if (view.byteLength >= 10 && ascii(view, 0, 3) === "ID3") {
    const size = ((view.getUint8(6) & 0x7f) << 21) | ((view.getUint8(7) & 0x7f) << 14)
      | ((view.getUint8(8) & 0x7f) << 7) | (view.getUint8(9) & 0x7f);
    offset = 10 + size + (view.getUint8(5) & 0x10 ? 10 : 0);
  }
  const first = parseMp3Frame(view, offset);
  if (!first) {
    // No frame at the tag end — scan forward for the first sync.
    let found = -1;
    for (let i = offset; i + 1 < view.byteLength; i += 1) {
      if (parseMp3Frame(view, i)) { found = i; break; }
    }
    if (found < 0) return null;
    offset = found;
  }
  const head = parseMp3Frame(view, offset);
  if (!head) return null;
  // Xing/Info header (VBR): frame count lives in the first frame,
  // after the header + side info. Exact for VBR; the frame walk
  // below is the fallback.
  const sideInfo = head.version === 1 ? (head.channels === 1 ? 17 : 32) : (head.channels === 1 ? 9 : 17);
  const xingAt = offset + 4 + sideInfo;
  if (xingAt + 12 <= view.byteLength) {
    const tag = ascii(view, xingAt, 4);
    if (tag === "Xing" || tag === "Info") {
      const flags = view.getUint32(xingAt + 4, false);
      if (flags & 0x01) {
        const frames = view.getUint32(xingAt + 8, false);
        if (frames > 0) return sane((frames * head.samplesPerFrame) / head.sampleRate);
      }
    }
  }
  // Walk the frames, resyncing past junk (tags, padding) one byte at a time.
  let samples = 0;
  let frames = 0;
  let cursor = offset;
  while (cursor + 4 <= view.byteLength) {
    const frame = parseMp3Frame(view, cursor);
    if (!frame) { cursor += 1; continue; }
    samples += frame.samplesPerFrame;
    frames += 1;
    cursor += frame.frameLength;
  }
  if (frames === 0) return null;
  // All frames in one file share a sample rate in practice; the first
  // frame's rate is the file's rate.
  return sane(samples / head.sampleRate);
}

/* ------------------------------------------------------------------ */
/* MP4 / M4A                                                           */
/* ------------------------------------------------------------------ */

interface Mvhd {
  timescale: number;
  duration: number;
}

function parseMvhd(view: DataView, start: number, size: number): Mvhd | null {
  if (size < 20) return null;
  const version = view.getUint8(start);
  if (version === 1) {
    if (size < 32) return null;
    const timescale = view.getUint32(start + 20, false);
    const duration = Number(view.getBigUint64(start + 24, false));
    return { timescale, duration };
  }
  if (version === 0) {
    const timescale = view.getUint32(start + 12, false);
    const duration = view.getUint32(start + 16, false);
    return { timescale, duration };
  }
  return null;
}

function probeMp4(view: DataView): number | null {
  // Walk boxes; a box size of 1 means a 64-bit largesize follows,
  // size 0 means the box runs to the end of its parent.
  function boxes(start: number, end: number, visit: (type: string, content: number, contentEnd: number) => void): void {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset, false);
      const type = ascii(view, offset + 4, 4);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        size = Number(view.getBigUint64(offset + 8, false));
        header = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < header || offset + size > end) break;
      visit(type, offset + header, offset + size);
      offset += size;
    }
  }
  let movie: Mvhd | null = null;
  let audioTrack: Mvhd | null = null;
  boxes(0, view.byteLength, (type, content, contentEnd) => {
    if (type !== "moov") return;
    boxes(content, contentEnd, (innerType, innerContent, innerEnd) => {
      if (innerType === "mvhd") {
        movie = parseMvhd(view, innerContent, innerEnd - innerContent);
      } else if (innerType === "trak" && !audioTrack) {
        // One track: its mdia holds the handler (soun = audio)
        // and the media header with this track's duration.
        let isAudio = false;
        let trackMdhd: Mvhd | null = null;
        boxes(innerContent, innerEnd, (trakType, trakContent, trakEnd) => {
          if (trakType !== "mdia") return;
          boxes(trakContent, trakEnd, (mdiaType, mdiaContent, mdiaEnd) => {
            if (mdiaType === "hdlr" && mdiaEnd - mdiaContent >= 12) {
              if (ascii(view, mdiaContent + 8, 4) === "soun") isAudio = true;
            } else if (mdiaType === "mdhd") {
              trackMdhd = parseMvhd(view, mdiaContent, mdiaEnd - mdiaContent);
            }
          });
        });
        if (isAudio && trackMdhd) audioTrack = trackMdhd;
      }
    });
  });
  // Prefer the movie header; fall back to the audio track.
  // (Typed explicitly: both are only assigned inside the box-walk
  // closures, so narrowing would otherwise read them as null.)
  const candidates: Array<Mvhd | null> = [movie, audioTrack];
  for (const candidate of candidates) {
    if (candidate && candidate.timescale > 0 && candidate.duration > 0) {
      return sane(candidate.duration / candidate.timescale);
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Ogg                                                                 */
/* ------------------------------------------------------------------ */

function probeOgg(view: DataView): number | null {
  let offset = 0;
  let serial: number | null = null;
  let sampleRate = 0;
  let maxGranule = -1;
  let sawPage = false;
  while (offset + 27 <= view.byteLength) {
    if (ascii(view, offset, 4) !== "OggS") break;
    const granule = Number(view.getBigInt64(offset + 6, true));
    const pageSerial = view.getUint32(offset + 14, true);
    const segments = view.getUint8(offset + 26);
    const headerEnd = offset + 27 + segments;
    if (headerEnd > view.byteLength) break;
    let packetBytes = 0;
    for (let i = 0; i < segments; i += 1) packetBytes += view.getUint8(offset + 27 + i);
    const dataStart = headerEnd;
    const dataEnd = dataStart + packetBytes;
    if (dataEnd > view.byteLength) break;
    if (serial == null) serial = pageSerial;
    if (pageSerial === serial) {
      if (sampleRate === 0 && packetBytes >= 19) {
        if (ascii(view, dataStart, 8) === "OpusHead") {
          sampleRate = 48000;
        } else if (view.getUint8(dataStart) === 0x01 && ascii(view, dataStart + 1, 6) === "vorbis" && packetBytes >= 16) {
          sampleRate = view.getUint32(dataStart + 12, true);
        }
      }
      if (granule >= 0 && granule > maxGranule) maxGranule = granule;
      sawPage = true;
    }
    offset = dataEnd;
  }
  if (!sawPage || sampleRate <= 0 || maxGranule <= 0) return null;
  return sane(maxGranule / sampleRate);
}

/* ------------------------------------------------------------------ */
/* WebM (EBML)                                                         */
/* ------------------------------------------------------------------ */

function readVintId(view: DataView, offset: number): { value: number; length: number } | null {
  if (offset >= view.byteLength) return null;
  const first = view.getUint8(offset);
  let length = 1;
  if ((first & 0x80) !== 0) length = 1;
  else if ((first & 0x40) !== 0) length = 2;
  else if ((first & 0x20) !== 0) length = 3;
  else if ((first & 0x10) !== 0) length = 4;
  else return null;
  if (offset + length > view.byteLength) return null;
  let value = 0;
  for (let i = 0; i < length; i += 1) value = value * 256 + view.getUint8(offset + i);
  return { value, length };
}

function readVintSize(view: DataView, offset: number): { size: number; length: number } | null {
  if (offset >= view.byteLength) return null;
  const first = view.getUint8(offset);
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) { length += 1; mask >>= 1; }
  if (length > 8) return null;
  if (offset + length > view.byteLength) return null;
  let value = first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < length; i += 1) {
    const byte = view.getUint8(offset + i);
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  // All value bits set means "unknown size" — the element runs to
  // the end of its parent.
  return { size: allOnes ? -1 : value, length };
}

function readEbmlUint(view: DataView, offset: number, size: number): number {
  let value = 0;
  for (let i = 0; i < size && offset + i < view.byteLength; i += 1) {
    value = value * 256 + view.getUint8(offset + i);
  }
  return value;
}

function readEbmlFloat(view: DataView, offset: number, size: number): number {
  if (size === 8 && offset + 8 <= view.byteLength) return view.getFloat64(offset, false);
  if (size === 4 && offset + 4 <= view.byteLength) return view.getFloat32(offset, false);
  return NaN;
}

/** Opus frame duration (ms) for a TOC config byte, RFC 6716 §3.1. */
function opusFrameDurationMs(toc: number): number {
  const config = toc >> 3;
  if (config < 4) return 10;
  if (config < 8) return 20;
  if (config < 12) return 40;
  if (config < 14) return 60;
  if (config < 16) return 80;
  if (config < 18) return 100;
  if (config < 20) return 120;
  if (config < 24) return 10;
  if (config < 28) return 20;
  return 40;
}

interface WebmBlock {
  track: number;
  timecode: number;
  durationMs: number;
}

function parseWebmBlock(view: DataView, start: number, end: number, codecs: Map<number, string>): WebmBlock | null {
  const trackId = readVintId(view, start);
  if (!trackId) return null;
  let cursor = start + trackId.length;
  if (cursor + 2 > end) return null;
  const timecode = view.getInt16(cursor, false);
  cursor += 2;
  if (cursor >= end) return null;
  // Flags byte: bits 1-2 are the lace count (0 = no lacing).
  const flags = view.getUint8(cursor);
  cursor += 1;
  const laceCount = (flags >> 1) & 0x03;
  // A block's track number is a vint *value*: the marker bit is
  // stripped, unlike an element ID (0x81 means track 1, not 129).
  const track = trackId.value & ((1 << (7 * trackId.length)) - 1);
  const codec = codecs.get(track);
  let durationMs = 0;
  if (codec === "A_OPUS" && cursor < end) {
    const toc = view.getUint8(cursor);
    const code = toc & 0x03;
    let frames = 1;
    if (code === 1 || code === 2) frames = 2;
    else if (code === 3) {
      if (cursor + 1 < end) frames = Math.max(1, view.getUint8(cursor + 1));
    }
    durationMs = frames * opusFrameDurationMs(toc);
  }
  void laceCount;
  return { track, timecode, durationMs };
}

function probeWebm(view: DataView): number | null {
  // Walk the top level for the Segment, then its children.
  let offset = 0;
  let segmentStart = -1;
  let segmentEnd = view.byteLength;
  while (offset < view.byteLength) {
    const id = readVintId(view, offset);
    if (!id) break;
    const size = readVintSize(view, offset + id.length);
    if (!size) break;
    const content = offset + id.length + size.length;
    const end = size.size < 0 ? view.byteLength : Math.min(view.byteLength, content + size.size);
    if (id.value === 0x18538067) {
      segmentStart = content;
      segmentEnd = end;
      break;
    }
    offset = end;
  }
  if (segmentStart < 0) return null;

  let timestampScale = 1_000_000;
  let durationElement: number | null = null;
  const codecs = new Map<number, string>();
  let clusterEndMs = -1;

  // One pass over the Segment's children. Clusters are parsed inline
  // (their blocks carry the ground-truth end time); everything else
  // is read as a master element and walked one level deeper.
  let cursor = segmentStart;
  while (cursor < segmentEnd) {
    const id = readVintId(view, cursor);
    if (!id) break;
    const size = readVintSize(view, cursor + id.length);
    if (!size) break;
    const content = cursor + id.length + size.length;
    const end = size.size < 0 ? segmentEnd : Math.min(segmentEnd, content + size.size);
    if (id.value === 0x1549a966) {
      // Info
      let inner = content;
      while (inner < end) {
        const child = readVintId(view, inner);
        if (!child) break;
        const childSize = readVintSize(view, inner + child.length);
        if (!childSize) break;
        const childContent = inner + child.length + childSize.length;
        const childEnd = childSize.size < 0 ? end : Math.min(end, childContent + childSize.size);
        if (child.value === 0x2ad7b1) timestampScale = readEbmlUint(view, childContent, childEnd - childContent) || 1_000_000;
        if (child.value === 0x4489) durationElement = readEbmlFloat(view, childContent, childEnd - childContent);
        inner = childEnd;
      }
    } else if (id.value === 0x1654ae6b) {
      // Tracks — map track number to codec.
      let inner = content;
      while (inner < end) {
        const entry = readVintId(view, inner);
        if (!entry) break;
        const entrySize = readVintSize(view, inner + entry.length);
        if (!entrySize) break;
        const entryContent = inner + entry.length + entrySize.length;
        const entryEnd = entrySize.size < 0 ? end : Math.min(end, entryContent + entrySize.size);
        if (entry.value === 0xae) {
          let trackNumber = 0;
          let codecId = "";
          let trackCursor = entryContent;
          while (trackCursor < entryEnd) {
            const field = readVintId(view, trackCursor);
            if (!field) break;
            const fieldSize = readVintSize(view, trackCursor + field.length);
            if (!fieldSize) break;
            const fieldContent = trackCursor + field.length + fieldSize.length;
            const fieldEnd = fieldSize.size < 0 ? entryEnd : Math.min(entryEnd, fieldContent + fieldSize.size);
            if (field.value === 0xd7) trackNumber = readEbmlUint(view, fieldContent, fieldEnd - fieldContent);
            if (field.value === 0x86) codecId = ascii(view, fieldContent, fieldEnd - fieldContent);
            trackCursor = fieldEnd;
          }
          if (trackNumber > 0 && codecId) codecs.set(trackNumber, codecId);
        }
        inner = entryEnd;
      }
    } else if (id.value === 0x1f43b675) {
      // Cluster — timestamp + blocks.
      let clusterTimestamp = 0;
      let inner = content;
      while (inner < end) {
        const child = readVintId(view, inner);
        if (!child) break;
        const childSize = readVintSize(view, inner + child.length);
        if (!childSize) break;
        const childContent = inner + child.length + childSize.length;
        const childEnd = childSize.size < 0 ? end : Math.min(end, childContent + childSize.size);
        if (child.value === 0xe7) {
          clusterTimestamp = readEbmlUint(view, childContent, childEnd - childContent);
        } else if (child.value === 0xa3) {
          const block = parseWebmBlock(view, childContent, childEnd, codecs);
          if (block) {
            const blockEnd = clusterTimestamp + block.timecode + block.durationMs;
            if (blockEnd > clusterEndMs) clusterEndMs = blockEnd;
          }
        } else if (child.value === 0xa0) {
          // BlockGroup — find its Block child.
          let groupCursor = childContent;
          while (groupCursor < childEnd) {
            const groupChild = readVintId(view, groupCursor);
            if (!groupChild) break;
            const groupSize = readVintSize(view, groupCursor + groupChild.length);
            if (!groupSize) break;
            const groupContent = groupCursor + groupChild.length + groupSize.length;
            const groupEnd = groupSize.size < 0 ? childEnd : Math.min(childEnd, groupContent + groupSize.size);
            if (groupChild.value === 0xa1) {
              const block = parseWebmBlock(view, groupContent, groupEnd, codecs);
              if (block) {
                const blockEnd = clusterTimestamp + block.timecode + block.durationMs;
                if (blockEnd > clusterEndMs) clusterEndMs = blockEnd;
              }
            }
            groupCursor = groupEnd;
          }
        }
        inner = childEnd;
      }
    }
    cursor = end;
  }

  // Frames win over the Duration element: MediaRecorder files are
  // known to carry a wrong or missing Duration, and the blocks are
  // the audio itself.
  if (clusterEndMs >= 0) return sane((clusterEndMs * timestampScale) / 1e9);
  if (durationElement != null) return sane((durationElement * timestampScale) / 1e9);
  return null;
}
