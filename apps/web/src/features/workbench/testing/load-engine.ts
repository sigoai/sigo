import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { loadBindings } from "@sigo/terminal-engine/bindings";
import { vi } from "vitest";

/** Read the engine from disk even when jsdom resolves its URL against the page. */
export async function loadTestEngine() {
  const bindings = createRequire(import.meta.url).resolve("@sigo/terminal-engine/bindings");
  const bytes = await readFile(join(dirname(bindings), "../wasm/sigo_web_bindings_bg.wasm"));
  vi.stubGlobal(
    "fetch",
    async () => new Response(bytes, { headers: { "Content-Type": "application/wasm" } }),
  );
  try {
    return await loadBindings();
  } finally {
    vi.unstubAllGlobals();
  }
}
