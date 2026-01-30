import muxjs from "mux.js";

export class TsTransmuxer {
  private transmuxer = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: false });
  private initAppended = false;

  reset(): void {
    this.transmuxer = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: false });
    this.initAppended = false;
  }

  async transmux(data: ArrayBuffer): Promise<TransmuxResult> {
    return new Promise<TransmuxResult>((resolve, reject) => {
      let initSegment: Uint8Array | undefined;
      let mediaSegment: Uint8Array | undefined;
      let startTime: number | undefined;

      const onData = (segment: { initSegment?: Uint8Array; data: Uint8Array; segmentInfo?: { baseMediaDecodeTime?: number; timescale?: number; start?: number; pts?: number } } & Record<string, unknown>) => {
        initSegment = segment.initSegment ?? initSegment;
        mediaSegment = segment.data;
        const info = segment.segmentInfo ?? (segment as any).info ?? (segment as any).timelineInfo;
        if (info) {
          if (typeof info.start === "number") {
            startTime = info.start;
          } else if (typeof info.baseMediaDecodeTime === "number" && typeof info.timescale === "number") {
            startTime = info.baseMediaDecodeTime / info.timescale;
          } else if (typeof info.pts === "number") {
            const timescale = typeof info.timescale === "number" ? info.timescale : 90000;
            startTime = info.pts / timescale;
          }
        }
      };

      const onDone = () => {
        this.transmuxer.off("data", onData);
        this.transmuxer.off("done", onDone);

        if (!mediaSegment) {
          reject(new Error("No media segment produced by transmuxer."));
          return;
        }

        const parts: Uint8Array[] = [];
        if (!this.initAppended && initSegment) {
          parts.push(initSegment);
          this.initAppended = true;
        }
        parts.push(mediaSegment);
        resolve({ data: concatBuffers(parts), startTime });
      };

      this.transmuxer.on("data", onData);
      this.transmuxer.on("done", onDone);
      this.transmuxer.push(new Uint8Array(data));
      this.transmuxer.flush();
    });
  }
}

export interface TransmuxResult {
  data: ArrayBuffer;
  startTime?: number;
}

function concatBuffers(parts: Uint8Array[]): ArrayBuffer {
  const totalLength = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output.buffer;
}