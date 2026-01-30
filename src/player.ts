import type { MediaPlaylist, MediaSegment } from "./types.js";
import type { TransmuxResult } from "./transmux/ts-transmuxer.js";
import { StreamController, type Fetcher } from "./stream/stream-controller.js";
import { MseController } from "./mse/mse-controller.js";
import { EventEmitter } from "./util/event-emitter.js";

interface PlayerEvents {
  error: { error: Error };
  ready: { media: HTMLMediaElement };
  playlist: { playlist: MediaPlaylist };
}

export interface PlayerOptions {
  mimeType: string;
  fetcher?: Fetcher;
  segmentTransformer?: (segment: MediaSegment, data: ArrayBuffer) => ArrayBuffer | TransmuxResult | Promise<ArrayBuffer | TransmuxResult>;
  segmentReset?: () => void;
  backBufferSeconds?: number;
}

export class HlsPlayer extends EventEmitter<PlayerEvents> {
  private stream = new StreamController();
  private mse = new MseController();
  private fetcher: Fetcher;
  private mimeType: string;
  private baseUrl = "";
  private segmentTransformer?: (segment: MediaSegment, data: ArrayBuffer) => ArrayBuffer | TransmuxResult | Promise<ArrayBuffer | TransmuxResult>;
  private segmentReset?: () => void;
  private media?: HTMLMediaElement;
  private segmentStartTimes: number[] = [];
  private totalDuration = 0;
  private pumping = false;
  private seeking = false;
  private resetInProgress: Promise<void> | null = null;
  private seekHandlersBound = false;
  private backBufferSeconds = 30;
  private pendingSeekTime: number | null = null;
  private resetToken = 0;

  constructor(options: PlayerOptions) {
    super();
    this.fetcher = options.fetcher ?? fetch;
    this.mimeType = options.mimeType;
    this.segmentTransformer = options.segmentTransformer;
    this.segmentReset = options.segmentReset;
    this.backBufferSeconds = options.backBufferSeconds ?? 30;

    this.stream.on("error", ({ error }) => this.emit("error", { error }));
    this.mse.on("error", ({ error }) => this.emit("error", { error }));
  }

  async attach(media: HTMLMediaElement): Promise<void> {
    this.media = media;
    this.mse.attach(media);
    await this.mse.waitForOpen();
    this.mse.addSourceBuffer(this.mimeType);
    this.mse.bindMedia(this.mimeType, media, this.backBufferSeconds);
    this.bindSeekHandlers();
    this.emit("ready", { media });
  }

  async load(url: string): Promise<void> {
    this.baseUrl = url;
    const playlist = await this.stream.load(url, this.fetcher);
    if (playlist.type === "master") {
      await this.stream.loadVariant(0, url, this.fetcher);
    }
    const mediaPlaylist = this.stream.getMediaPlaylist();
    if (!mediaPlaylist) {
      throw new Error("Media playlist not available.");
    }
    const playlistUrl = this.stream.getPlaylistUrl();
    if (playlistUrl) {
      this.baseUrl = playlistUrl;
    }
    this.buildTimeline(mediaPlaylist);
    if (Number.isFinite(this.totalDuration)) {
      this.mse.setDuration(this.totalDuration);
    }
    this.emit("playlist", { playlist: mediaPlaylist });
  }

  async pump(minBufferSeconds = 6, maxBufferSeconds = 30): Promise<void> {
    if (this.pumping) {
      return;
    }
    this.pumping = true;
    const mediaPlaylist = this.stream.getMediaPlaylist();
    if (!mediaPlaylist) {
      this.pumping = false;
      throw new Error("Media playlist not available.");
    }
    if (!this.media) {
      this.pumping = false;
      throw new Error("Media element is not attached.");
    }

    const media = this.media;

    let segmentInfo: { segment: MediaSegment; index: number } | undefined;
    let lastResetToken = this.resetToken;
    while (true) {
      if (this.resetInProgress) {
        await delay(100);
        continue;
      }
      if (lastResetToken !== this.resetToken) {
        segmentInfo = undefined;
        lastResetToken = this.resetToken;
      }
      if (!segmentInfo) {
        segmentInfo = this.stream.getNextSegmentInfo();
      }
      if (!segmentInfo) {
        break;
      }
      const segment = segmentInfo.segment;
      const segmentIndex = segmentInfo.index;
      const currentTime = media.currentTime;
      const bufferedInfo = findBufferedRange(media.buffered, currentTime);

      if (!bufferedInfo) {
        if (media.buffered.length === 0) {
          // buffer is empty, allow refill
        } else {
          if (!this.resetInProgress) {
            this.resetInProgress = this.resetForSeek(currentTime, mediaPlaylist)
              .finally(() => {
                this.resetInProgress = null;
              });
          }
          await delay(100);
          segmentInfo = undefined;
          continue;
        }
      }

      const bufferedAhead = bufferedInfo ? bufferedInfo.end - currentTime : 0;
      if (bufferedAhead >= maxBufferSeconds) {
        await waitForMediaProgress(media, 250);
        continue;
      }

      if (bufferedAhead < minBufferSeconds) {
        await this.trimBackBuffer(currentTime);
        const data = await this.stream.fetchSegment(segment, this.baseUrl, this.fetcher);
        const transformed = this.segmentTransformer
          ? await this.segmentTransformer(segment, data)
          : data;
        const { payload, startTime } = normalizeTransformResult(transformed);
        const expectedStart = this.segmentStartTimes[segmentIndex];
        const desiredStart = this.pendingSeekTime ?? getBufferedEnd(media.buffered) ?? expectedStart ?? 0;
        const baseStart = startTime ?? 0;
        await this.mse.setTimestampOffsetAsync(this.mimeType, desiredStart - baseStart);
        await this.mse.appendSegmentAsync(this.mimeType, payload);
        if (this.pendingSeekTime !== null) {
          this.pendingSeekTime = null;
        }
        segmentInfo = undefined;
        continue;
      }

      await waitForMediaProgress(media, 250);
    }

    await this.mse.waitForIdle(this.mimeType);
    if (mediaPlaylist.endList) {
      this.mse.endOfStream();
    }
    this.pumping = false;
  }

  private buildTimeline(playlist: MediaPlaylist): void {
    this.segmentStartTimes = [];
    let current = 0;
    for (const segment of playlist.segments) {
      this.segmentStartTimes.push(current);
      current += segment.duration;
    }
    this.totalDuration = current;
  }

  private async resetForSeek(time: number, playlist: MediaPlaylist): Promise<void> {
    if (!this.media) {
      return;
    }
    const index = findSegmentIndexByTime(this.segmentStartTimes, playlist.segments, time);
    this.stream.setNextSegmentIndex(index);
    this.segmentReset?.();
    this.pendingSeekTime = time;
    this.resetToken += 1;

    const ranges = this.media.buffered;
    for (let i = 0; i < ranges.length; i += 1) {
      const start = ranges.start(i);
      const end = ranges.end(i);
      await this.mse.removeRangeAsync(this.mimeType, start, end);
      await delay(0);
    }
  }

  private bindSeekHandlers(): void {
    if (!this.media || this.seekHandlersBound) {
      return;
    }
    this.seekHandlersBound = true;
    this.media.addEventListener("seeking", () => {
      this.seeking = true;
      this.scheduleReset();
    });
    this.media.addEventListener("seeked", () => {
      this.seeking = false;
    });
  }

  private scheduleReset(): void {
    if (this.resetInProgress || !this.media) {
      return;
    }
    const mediaPlaylist = this.stream.getMediaPlaylist();
    if (!mediaPlaylist) {
      return;
    }
    const time = this.media.currentTime;
    this.resetInProgress = (async () => {
      try {
        await this.resetForSeek(time, mediaPlaylist);
      } finally {
        this.resetInProgress = null;
        this.seeking = false;
      }
    })();
  }

  private async trimBackBuffer(currentTime: number): Promise<void> {
    if (!this.media) {
      return;
    }
    const safeEnd = currentTime - this.backBufferSeconds;
    if (safeEnd <= 0) {
      return;
    }
    const ranges = this.media.buffered;
    for (let i = 0; i < ranges.length; i += 1) {
      const start = ranges.start(i);
      const end = ranges.end(i);
      if (end <= safeEnd) {
        await this.mse.removeRangeAsync(this.mimeType, start, end);
      } else if (start < safeEnd) {
        await this.mse.removeRangeAsync(this.mimeType, start, safeEnd);
      }
    }
  }
}

function normalizeTransformResult(
  result: ArrayBuffer | TransmuxResult,
): { payload: ArrayBuffer; startTime?: number } {
  if (result instanceof ArrayBuffer) {
    return { payload: result };
  }
  return { payload: result.data, startTime: result.startTime };
}

function findBufferedRange(buffered: TimeRanges, time: number): { start: number; end: number } | null {
  for (let i = 0; i < buffered.length; i += 1) {
    const start = buffered.start(i);
    const end = buffered.end(i);
    if (time >= start && time <= end) {
      return { start, end };
    }
  }
  return null;
}

function waitForMediaProgress(media: HTMLMediaElement, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let resolved = false;
    const handler = () => {
      if (!resolved) {
        resolved = true;
        media.removeEventListener("timeupdate", handler);
        resolve();
      }
    };
    media.addEventListener("timeupdate", handler, { once: true });
    setTimeout(handler, timeoutMs);
  });
}

function findSegmentIndexByTime(
  startTimes: number[],
  segments: MediaSegment[],
  time: number,
): number {
  if (startTimes.length === 0) {
    return 0;
  }
  for (let i = 0; i < startTimes.length; i += 1) {
    const start = startTimes[i];
    if (start === undefined) {
      continue;
    }
    const duration = segments[i]?.duration ?? 0;
    if (time >= start && time < start + duration) {
      return i;
    }
  }
  return Math.max(0, startTimes.length - 1);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getBufferedEnd(buffered: TimeRanges): number | null {
  if (buffered.length === 0) {
    return null;
  }
  return buffered.end(buffered.length - 1);
}