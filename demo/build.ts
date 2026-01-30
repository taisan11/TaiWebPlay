const result = await Bun.build({
    entrypoints: ["./demo/index.html"],
    minify: true,
    target: "browser",
    outdir: "./demo/dist",
});

if (!result.success) {
    const summary = result.logs.map((log) => log.message).join("\n");
    throw new Error(`Build failed:\n${summary}`);
} else {
    console.log("Build succeeded");
}
