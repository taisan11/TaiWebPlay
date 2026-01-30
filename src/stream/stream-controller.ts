import type { MasterPlaylist, MediaPlaylist, MediaSegment, ParsedPlaylist } from "../types.js";
import { parseM3U8 } from "../m3u8/parser.js";
import { EventEmitter } from "../util/event-emitter.js";

export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface StreamEvents {
  playlistLoaded: ParsedPlaylist;
  segmentLoaded: { segment: MediaSegment; data: ArrayBuffer };
  error: { error: Error };
}

export class StreamController extends EventEmitter<StreamEvents> {
  private master?: MasterPlaylist;
  private media?: MediaPlaylist;
  private currentVariantIndex = 0;
  private nextSegmentIndex = 0;
  private lastPlaylistUrl?: string;

  async load(url: string, fetcher: Fetcher = fetch): Promise<ParsedPlaylist> {
    const response = await fetcher(url);
    if (!response.ok) {
      const error = new Error(`Playlist fetch failed: ${response.status}`);
      this.emit("error", { error });
      throw error;
    }
    const text = await response.text();
    const playlist = parseM3U8(text);
    this.lastPlaylistUrl = url;
    this.applyPlaylist(playlist);
    this.emit("playlistLoaded", playlist);
    return playlist;
  }

  async loadVariant(index: number, baseUrl: string, fetcher: Fetcher = fetch): Promise<MediaPlaylist> {
    if (!this.master) {
      const error = new Error("Master playlist is not loaded.");
      this.emit("error", { error });
      throw error;
    }
    if (index < 0 || index >= this.master.variants.length) {
      const error = new Error("Variant index out of range.");
      this.emit("error", { error });
      throw error;
    }

    this.currentVariantIndex = index;
    const variant = this.master.variants[index];
    if (!variant) {
      const error = new Error("Variant not found.");
      this.emit("error", { error });
      throw error;
    }
    const resolved = resolveUrl(baseUrl, variant.uri);
    const playlist = await this.load(resolved, fetcher);
    if (playlist.type !== "media") {
      const error = new Error("Variant playlist did not resolve to media playlist.");
      this.emit("error", { error });
      throw error;
    }
    return playlist;
  }

  setMediaPlaylist(playlist: MediaPlaylist): void {
    this.media = playlist;
    this.nextSegmentIndex = 0;
  }

  getMediaPlaylist(): MediaPlaylist | undefined {
    return this.media;
  }

  getMasterPlaylist(): MasterPlaylist | undefined {
    return this.master;
  }

  getPlaylistUrl(): string | undefined {
    return this.lastPlaylistUrl;
  }

  getNextSegment(): MediaSegment | undefined {
    if (!this.media) {
      return undefined;
    }
    if (this.nextSegmentIndex >= this.media.segments.length) {
      return undefined;
    }
    const segment = this.media.segments[this.nextSegmentIndex];
    this.nextSegmentIndex += 1;
    return segment;
  }

  getNextSegmentInfo(): { segment: MediaSegment; index: number } | undefined {
    if (!this.media) {
      return undefined;
    }
    if (this.nextSegmentIndex >= this.media.segments.length) {
      return undefined;
    }
    const index = this.nextSegmentIndex;
    const segment = this.media.segments[index];
    if (!segment) {
      return undefined;
    }
    this.nextSegmentIndex += 1;
    return { segment, index };
  }

  setNextSegmentIndex(index: number): void {
    if (index < 0) {
      this.nextSegmentIndex = 0;
      return;
    }
    if (!this.media) {
      this.nextSegmentIndex = index;
      return;
    }
    this.nextSegmentIndex = Math.min(index, this.media.segments.length);
  }

  resetSegmentPointer(): void {
    this.nextSegmentIndex = 0;
  }

  async fetchSegment(segment: MediaSegment, baseUrl: string, fetcher: Fetcher = fetch): Promise<ArrayBuffer> {
    const resolved = resolveUrl(baseUrl, segment.uri);
    const response = await fetcher(resolved);
    if (!response.ok) {
      const error = new Error(`Segment fetch failed: ${response.status}`);
      this.emit("error", { error });
      throw error;
    }
    const data = await response.arrayBuffer();
    this.emit("segmentLoaded", { segment, data });
    return data;
  }

  private applyPlaylist(playlist: ParsedPlaylist): void {
    if (playlist.type === "master") {
      this.master = playlist;
    } else {
      this.media = playlist;
      this.nextSegmentIndex = 0;
    }
  }
}

function resolveUrl(baseUrl: string, target: string): string {
  try {
    return new URL(target, baseUrl).toString();
  } catch {
    return target;
  }
}