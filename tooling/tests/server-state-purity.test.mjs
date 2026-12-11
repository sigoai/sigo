import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, it } from "vitest";

import { findClientStateImports } from "../check/server-state-purity.mjs";

it("rejects client state behind an intermediate runtime module", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sigo-server-purity-"));
  try {
    const entry = join(directory, "server.mjs");
    writeFileSync(entry, 'import "./adapter.mjs";');
    writeFileSync(join(directory, "adapter.mjs"), 'await import("zustand/vanilla");');
    const failures = await findClientStateImports([entry]);
    expect(failures).toEqual([expect.stringContaining("adapter.mjs: zustand/vanilla")]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("keeps server, Worker and Desktop main builds free of client state runtimes", async () => {
  const roots = [
    "apps/server/dist/index.js",
    "apps/relay/dist/index.js",
    "apps/self-host/dist/index.js",
    "apps/turbo-cache/dist/index.js",
    "apps/host-daemon/dist/main.js",
    "apps/desktop/dist/main.js",
    "apps/desktop/dist/host-daemon-process.js",
    "apps/desktop/dist/preload.cjs",
  ].map((path) => resolve(path));
  for (const context of readdirSync("contexts")) {
    const directory = resolve("contexts", context);
    const { exports = {} } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    for (const entry of [exports["./contract"], exports["./server"]]) {
      const target = typeof entry === "string" ? entry : entry?.import;
      if (typeof target === "string") roots.push(resolve(directory, target));
    }
  }
  expect(await findClientStateImports(roots)).toEqual([]);
}, 30_000);
