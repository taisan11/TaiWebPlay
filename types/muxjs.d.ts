declare module "mux.js" {
  namespace muxjs {
    namespace mp4 {
      interface TransmuxerOptions {
        keepOriginalTimestamps?: boolean;
      }

      interface TransmuxedSegment {
        initSegment?: Uint8Array;
        data: Uint8Array;
        segmentInfo?: {
          baseMediaDecodeTime?: number;
          timescale?: number;
          start?: number;
          pts?: number;
        };
      }

      type TransmuxerEvent = "data" | "done";

      class Transmuxer {
        constructor(options?: TransmuxerOptions);
        on(event: "data", handler: (segment: TransmuxedSegment) => void): void;
        on(event: "done", handler: () => void): void;
        off(event: TransmuxerEvent, handler: (...args: any[]) => void): void;
        push(data: Uint8Array): void;
        flush(): void;
      }
    }
  }

  export default muxjs;
}