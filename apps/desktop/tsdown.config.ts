import { defineConfig } from "tsdown";

// The main process is ESM; sandbox preload only supports CommonJS and outputs preload.cjs separately.
// Desktop does not publish exports or emit .d.ts files.
const shared = {
  outDir: "dist",
  platform: "node",
  unbundle: true,
  dts: false,
  deps: { neverBundle: true },
  fixedExtension: false,
  // Official Service origin and daemon protocol switch baked into released packages.
  define: {
    __SIGO_OFFICIAL_SERVICE__: JSON.stringify(process.env["VITE_SIGO_OFFICIAL_SERVICE"] ?? ""),
    __SIGO_DAEMON_PROTOCOL__: JSON.stringify(
      process.env["VITE_SIGO_DAEMON_PROTOCOL"] === "proto" ? "proto" : "orpc",
    ),
  },
} as const;

export default defineConfig([
  // The managed Host daemon runs in a utility process and loads host-daemon-process.js separately; terminals the create
  // menu starts as the Chat bridge run chat-bridge.js.
  {
    ...shared,
    entry: ["src/main.ts", "src/host-daemon-process.ts", "src/chat-bridge.ts"],
    format: "esm",
    clean: true,
  },
  { ...shared, entry: ["src/preload.cts"], format: "cjs", clean: false },
]);
