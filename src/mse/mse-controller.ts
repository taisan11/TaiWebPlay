import { EventEmitter } from "../util/event-emitter.js";

interface MseEvents {
  error: { error: Error };
  sourceOpen: { mediaSource: MediaSource };
  sourceEnded: { mediaSource: MediaSource };
}

export class MseController extends EventEmitter<MseEvents> {
  private media?: HTMLMediaElement;
  private mediaSource?: MediaSource;
  private sourceBuffers = new Map<string, SourceBuffer>();
  private queues = new Map<string, QueueItem[]>();
  private currentItems = new Map<string, QueueItem | null>();
  private openPromise?: Promise<MediaSource>;
  private resolveOpen?: (mediaSource: MediaSource) => void;
  private mediaByMimeType = new Map<string, HTMLMediaElement>();
  private backBufferSeconds = 30;

  attach(media: HTMLMediaElement): MediaSource {
    this.media = media;
    const mediaSource = new MediaSource();
    this.mediaSource = mediaSource;
    this.openPromise = new Promise<MediaSource>((resolve) => {
      this.resolveOpen = resolve;
    });

    mediaSource.addEventListener("sourceopen", () => {
      this.emit("sourceOpen", { mediaSource });
      this.resolveOpen?.(mediaSource);
    });
    mediaSource.addEventListener("sourceended", () => {
      this.emit("sourceEnded", { mediaSource });
    });
    mediaSource.addEventListener("error", () => {
      this.emit("error", { error: new Error("MediaSource error") });
    });

    media.src = URL.createObjectURL(mediaSource);
    return mediaSource;
  }

  bindMedia(mimeType: string, media: HTMLMediaElement, backBufferSeconds = 30): void {
    this.mediaByMimeType.set(mimeType, media);
    this.backBufferSeconds = backBufferSeconds;
  }

  detach(): void {
    if (this.media) {
      this.media.removeAttribute("src");
      this.media.load();
    }
    this.media = undefined;
    this.mediaSource = undefined;
    this.sourceBuffers.clear();
    this.queues.clear();
    this.openPromise = undefined;
    this.resolveOpen = undefined;
    this.mediaByMimeType.clear();
  }

  async waitForOpen(): Promise<MediaSource> {
    if (!this.mediaSource) {
      throw new Error("MediaSource is not attached.");
    }
    if (this.mediaSource.readyState === "open") {
      return this.mediaSource;
    }
    if (!this.openPromise) {
      this.openPromise = new Promise<MediaSource>((resolve) => {
        this.resolveOpen = resolve;
      });
    }
    return this.openPromise;
  }

  addSourceBuffer(mimeType: string): SourceBuffer {
    if (!this.mediaSource) {
      throw new Error("MediaSource is not attached.");
    }
    if (this.mediaSource.readyState !== "open") {
      throw new Error("MediaSource is not open.");
    }
    const sourceBuffer = this.mediaSource.addSourceBuffer(mimeType);
    sourceBuffer.mode = "sequence";
    sourceBuffer.addEventListener("updateend", () => {
      const current = this.currentItems.get(mimeType);
      if (current?.resolve) {
        current.resolve();
      }
      this.currentItems.set(mimeType, null);
      this.flushQueue(mimeType);
    });
    sourceBuffer.addEventListener("error", () => {
      this.emit("error", { error: new Error("SourceBuffer error") });
    });
    this.sourceBuffers.set(mimeType, sourceBuffer);
    this.queues.set(mimeType, []);
    this.currentItems.set(mimeType, null);
    return sourceBuffer;
  }

  appendSegment(mimeType: string, data: ArrayBuffer): void {
    this.enqueue(mimeType, { data });
  }

  appendSegmentAsync(mimeType: string, data: ArrayBuffer): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.enqueue(mimeType, { data, resolve, reject });
    });
  }

  async setTimestampOffsetAsync(mimeType: string, offsetSeconds: number): Promise<void> {
    const sourceBuffer = this.sourceBuffers.get(mimeType);
    if (!sourceBuffer) {
      throw new Error(`SourceBuffer not found for ${mimeType}.`);
    }
    if (sourceBuffer.updating) {
      await onceEvent(sourceBuffer, "updateend");
    }
    sourceBuffer.timestampOffset = offsetSeconds;
  }

  setDuration(duration: number): void {
    if (this.mediaSource) {
      this.mediaSource.duration = duration;
    }
  }

  endOfStream(): void {
    if (this.mediaSource && this.mediaSource.readyState === "open") {
      this.mediaSource.endOfStream();
    }
  }

  async removeRangeAsync(mimeType: string, start: number, end: number): Promise<void> {
    const sourceBuffer = this.sourceBuffers.get(mimeType);
    if (!sourceBuffer) {
      throw new Error(`SourceBuffer not found for ${mimeType}.`);
    }
    if (sourceBuffer.updating) {
      await onceEvent(sourceBuffer, "updateend");
    }
    sourceBuffer.remove(start, end);
    await onceEvent(sourceBuffer, "updateend");
  }

  async waitForIdle(mimeType: string): Promise<void> {
    const sourceBuffer = this.sourceBuffers.get(mimeType);
    if (!sourceBuffer) {
      throw new Error(`SourceBuffer not found for ${mimeType}.`);
    }
    while (sourceBuffer.updating || (this.queues.get(mimeType)?.length ?? 0) > 0 || this.currentItems.get(mimeType)) {
      await onceEvent(sourceBuffer, "updateend");
    }
  }

  private flushQueue(mimeType: string): void {
    const sourceBuffer = this.sourceBuffers.get(mimeType);
    if (!sourceBuffer || sourceBuffer.updating) {
      return;
    }
    const queue = this.queues.get(mimeType);
    if (!queue || queue.length === 0) {
      return;
    }
    const next = queue.shift();
    if (!next) {
      return;
    }
    this.currentItems.set(mimeType, next);
    try {
      sourceBuffer.appendBuffer(next.data);
    } catch (error) {
      const err = error instanceof Error ? error : new Error("appendBuffer failed");
      if (err.name === "QuotaExceededError") {
        void this.evictBackBuffer(mimeType).then(() => {
          this.currentItems.set(mimeType, null);
          this.flushQueue(mimeType);
        });
        return;
      }
      next.reject?.(err);
      this.currentItems.set(mimeType, null);
      this.emit("error", { error: err });
      this.flushQueue(mimeType);
    }
  }

  private enqueue(mimeType: string, item: QueueItem): void {
    const sourceBuffer = this.sourceBuffers.get(mimeType);
    if (!sourceBuffer) {
      throw new Error(`SourceBuffer not found for ${mimeType}.`);
    }
    const queue = this.queues.get(mimeType);
    if (!queue) {
      throw new Error(`Queue not found for ${mimeType}.`);
    }
    queue.push(item);
    this.flushQueue(mimeType);
  }

  private async evictBackBuffer(mimeType: string): Promise<void> {
    const media = this.mediaByMimeType.get(mimeType);
    if (!media || media.buffered.length === 0) {
      return;
    }
    const currentTime = media.currentTime;
    const safeEnd = currentTime - this.backBufferSeconds;
    if (safeEnd <= 0) {
      return;
    }
    const ranges = media.buffered;
    for (let i = 0; i < ranges.length; i += 1) {
      const start = ranges.start(i);
      const end = ranges.end(i);
      if (end <= safeEnd) {
        await this.removeRangeAsync(mimeType, start, end);
      } else if (start < safeEnd) {
        await this.removeRangeAsync(mimeType, start, safeEnd);
      }
    }
  }
}

interface QueueItem {
  data: ArrayBuffer;
  resolve?: () => void;
  reject?: (error: Error) => void;
}

function onceEvent(target: EventTarget, event: string): Promise<void> {
  return new Promise((resolve) => {
    const handler = () => {
      target.removeEventListener(event, handler);
      resolve();
    };
    target.addEventListener(event, handler, { once: true });
  });
}