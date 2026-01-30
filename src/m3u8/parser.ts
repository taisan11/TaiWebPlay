import type {
  MasterPlaylist,
  MasterVariant,
  MediaPlaylist,
  MediaSegment,
  ParsedPlaylist,
  SegmentKey,
  InitMap,
  ByteRange,
} from "../types.js";

const TAG_STREAM_INF = "#EXT-X-STREAM-INF";
const TAG_TARGET_DURATION = "#EXT-X-TARGETDURATION";
const TAG_VERSION = "#EXT-X-VERSION";
const TAG_ENDLIST = "#EXT-X-ENDLIST";
const TAG_MEDIA_SEQUENCE = "#EXT-X-MEDIA-SEQUENCE";
const TAG_PLAYLIST_TYPE = "#EXT-X-PLAYLIST-TYPE";
const TAG_INF = "#EXTINF";
const TAG_BYTERANGE = "#EXT-X-BYTERANGE";
const TAG_KEY = "#EXT-X-KEY";
const TAG_MAP = "#EXT-X-MAP";
const TAG_DISCONTINUITY = "#EXT-X-DISCONTINUITY";

export function parseM3U8(source: string): ParsedPlaylist {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const isMaster = lines.some((line) => line.startsWith(TAG_STREAM_INF));
  if (isMaster) {
    return parseMaster(lines);
  }
  return parseMedia(lines);
}

function parseMaster(lines: string[]): MasterPlaylist {
  const variants: MasterVariant[] = [];
  let pending: Partial<MasterVariant> | null = null;

  for (const line of lines) {
    if (line.startsWith(TAG_STREAM_INF)) {
      const attrs = parseAttributeList(line.slice(TAG_STREAM_INF.length + 1));
      pending = {
        bandwidth: parseNumber(attrs.BANDWIDTH),
        codecs: attrs.CODECS,
        resolution: parseResolution(attrs.RESOLUTION),
        audio: attrs.AUDIO,
        subtitles: attrs.SUBTITLES,
        frameRate: parseNumber(attrs["FRAME-RATE"]),
      };
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    if (pending) {
      variants.push({
        uri: line,
        ...pending,
      });
      pending = null;
    }
  }

  return { type: "master", variants };
}

function parseMedia(lines: string[]): MediaPlaylist {
  const segments: MediaSegment[] = [];

  let targetDuration: number | undefined;
  let version: number | undefined;
  let endList = false;
  let mediaSequence: number | undefined;
  let playlistType: "VOD" | "EVENT" | undefined;

  let pendingInf: { duration: number; title?: string } | null = null;
  let pendingByteRange: ByteRange | undefined;
  let pendingKey: SegmentKey | undefined;
  let pendingMap: InitMap | undefined;
  let pendingDiscontinuity = false;

  for (const line of lines) {
    if (line.startsWith(TAG_TARGET_DURATION)) {
      targetDuration = parseNumber(line.split(":")[1]);
      continue;
    }
    if (line.startsWith(TAG_VERSION)) {
      version = parseNumber(line.split(":")[1]);
      continue;
    }
    if (line.startsWith(TAG_MEDIA_SEQUENCE)) {
      mediaSequence = parseNumber(line.split(":")[1]);
      continue;
    }
    if (line.startsWith(TAG_PLAYLIST_TYPE)) {
      const value = line.split(":")[1]?.trim();
      if (value === "VOD" || value === "EVENT") {
        playlistType = value;
      }
      continue;
    }
    if (line.startsWith(TAG_ENDLIST)) {
      endList = true;
      continue;
    }
    if (line.startsWith(TAG_INF)) {
      const payload = line.slice(TAG_INF.length + 1);
      const [durationText, title] = payload.split(",", 2);
      if (durationText === undefined) {
        continue;
      }
      pendingInf = {
        duration: parseFloat(durationText),
        title: title?.trim() || undefined,
      };
      continue;
    }
    if (line.startsWith(TAG_BYTERANGE)) {
      pendingByteRange = parseByteRange(line.slice(TAG_BYTERANGE.length + 1));
      continue;
    }
    if (line.startsWith(TAG_KEY)) {
      const attrs = parseAttributeList(line.slice(TAG_KEY.length + 1));
      pendingKey = {
        method: attrs.METHOD ?? "NONE",
        uri: attrs.URI,
        iv: attrs.IV,
      };
      continue;
    }
    if (line.startsWith(TAG_MAP)) {
      const attrs = parseAttributeList(line.slice(TAG_MAP.length + 1));
      pendingMap = {
        uri: attrs.URI ?? "",
        byteRange: attrs.BYTERANGE ? parseByteRange(attrs.BYTERANGE) : undefined,
      };
      continue;
    }
    if (line.startsWith(TAG_DISCONTINUITY)) {
      pendingDiscontinuity = true;
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    if (pendingInf) {
      segments.push({
        uri: line,
        duration: pendingInf.duration,
        title: pendingInf.title,
        byteRange: pendingByteRange,
        discontinuity: pendingDiscontinuity || undefined,
        key: pendingKey,
        map: pendingMap,
      });
      pendingInf = null;
      pendingByteRange = undefined;
      pendingDiscontinuity = false;
      continue;
    }
  }

  return {
    type: "media",
    targetDuration,
    version,
    endList,
    mediaSequence,
    playlistType,
    segments,
  };
}

function parseAttributeList(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let buffer = "";
  let inQuotes = false;
  const parts: string[] = [];

  for (const char of input) {
    if (char === '"') {
      inQuotes = !inQuotes;
      buffer += char;
      continue;
    }
    if (char === "," && !inQuotes) {
      parts.push(buffer);
      buffer = "";
      continue;
    }
    buffer += char;
  }
  if (buffer.length > 0) {
    parts.push(buffer);
  }

  for (const part of parts) {
    const [rawKey, rawValue] = part.split("=", 2);
    if (!rawKey || rawValue === undefined) {
      continue;
    }
    const key = rawKey.trim();
    let value = rawValue.trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    attrs[key] = value;
  }

  return attrs;
}

function parseNumber(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseResolution(value: string | undefined): { width: number; height: number } | undefined {
  if (!value) {
    return undefined;
  }
  const parts = value.split("x");
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return undefined;
  }
  return { width, height };
}

function parseByteRange(value: string | undefined): ByteRange | undefined {
  if (!value) {
    return undefined;
  }
  const [lengthText, offsetText] = value.split("@");
  const length = Number(lengthText);
  if (!Number.isFinite(length)) {
    return undefined;
  }
  const offset = offsetText ? Number(offsetText) : undefined;
  return Number.isFinite(offset) ? { length, offset } : { length };
}