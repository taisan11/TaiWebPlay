import { HlsPlayer, TsTransmuxer } from "../src/index";

document.addEventListener("DOMContentLoaded", async () => {
    const video = document.getElementById("video") as HTMLVideoElement;
    const transmuxer = new TsTransmuxer();
    const player = new HlsPlayer({
        mimeType: 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
        segmentTransformer: async (_segment, data) => transmuxer.transmux(data),
        segmentReset: () => transmuxer.reset(),
    });
    player.on("error", ({ error }) => {
        console.error("Player error:", error);
    });
    player.on("ready", ({ media }) => {
        console.log("Player is ready with media element:", media);
    });
    player.on("playlist", ({ playlist }) => {
        console.log("Loaded playlist:", playlist);
    });
    await player.attach(video);
    await player.load("https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8");
    video.addEventListener("canplay", () => {
        void video.play();
    }, { once: true });
    void player.pump(6, 30);
});