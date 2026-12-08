// Node side: locate the bundled wasm and adapt worker_threads into a parser worker port. Node-only (tests and tooling).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import type { WorkerPort } from "./engine.ts";

/** Path to the bundled wasm: next to dist/ in builds, or in ../dist/ when running from source (tests); undefined if missing. */
export function vtWasmPath(): string | undefined {
  for (const candidate of [
    new URL("./ghostty-vt.wasm", import.meta.url),
    new URL("../dist/ghostty-vt.wasm", import.meta.url),
  ]) {
    const path = fileURLToPath(candidate);
    if (existsSync(path)) return path;
  }
  return undefined;
}

/** Compile the bundled wasm (or the wasm at a given path). */
export async function loadVtModule(
  path: string | undefined = vtWasmPath(),
): Promise<WebAssembly.Module> {
  if (!path)
    throw new Error(
      "Could not find ghostty-vt.wasm: build @sigo/terminal-vt first (pnpm --filter @sigo/terminal-vt build).",
    );
  return WebAssembly.compile(readFileSync(path));
}

/** Spawn a parser worker using worker_threads (defaults to the package node-worker entrypoint). */
export function nodeWorkerPort(
  script: URL = new URL(
    import.meta.url.endsWith(".ts") ? "./node-worker.ts" : "./node-worker.js",
    import.meta.url,
  ),
): WorkerPort {
  const worker = new Worker(script);
  return {
    postMessage: (message, transfer) => worker.postMessage(message, (transfer ?? []) as never),
    listen: (handler) => {
      worker.on("message", handler);
      worker.on("error", (error: unknown) =>
        handler({ t: "crash", reason: error instanceof Error ? error.message : String(error) }),
      );
    },
    terminate: () => {
      void worker.terminate();
    },
  };
}
