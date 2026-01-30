export type PlaylistType = "master" | "media";

export interface ByteRange {
  length: number;
  offset?: number;
}

export interface SegmentKey {
  method: string;
  uri?: string;
  iv?: string;
}

export interface InitMap {
  uri: string;
  byteRange?: ByteRange;
}

export interface MediaSegment {
  uri: string;
  duration: number;
  title?: string;
  byteRange?: ByteRange;
  discontinuity?: boolean;
  key?: SegmentKey;
  map?: InitMap;
}

export interface MediaPlaylist {
  type: "media";
  targetDuration?: number;
  version?: number;
  endList: boolean;
  mediaSequence?: number;
  playlistType?: "VOD" | "EVENT";
  segments: MediaSegment[];
}

export interface MasterVariant {
  uri: string;
  bandwidth?: number;
  codecs?: string;
  resolution?: { width: number; height: number };
  audio?: string;
  subtitles?: string;
  frameRate?: number;
}

export interface MasterPlaylist {
  type: "master";
  variants: MasterVariant[];
}

export type ParsedPlaylist = MediaPlaylist | MasterPlaylist;