import { createServer } from "node:net";

import { afterEach, expect, test } from "vitest";

import { startViteDev } from "./vite-dev.ts";

// `pnpm dev` pages require cross-origin isolation (ADR-0028): SPA HTML fallbacks (deep links like /computers/<id>)
// must also include COOP/COEP/CORP headers, otherwise `crossOriginIsolated` is false and the local terminal engine loses SharedArrayBuffer (SIGO-298).

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (!address || typeof address === "string") throw new Error("Unable to allocate port.");
  return address.port;
}

test(
  "deep-link SPA HTML fallback includes cross-origin isolation headers",
  { timeout: 60_000 },
  async () => {
    const port = await freePort();
    const server = await startViteDev({
      port,
      environmentId: "env-test",
      instance: "test",
      branch: "test",
    });
    closers.push(() => server.close());
    for (const path of ["/", "/computers/env-test/spaces/core/s1"]) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        headers: { Accept: "text/html" },
      });
      expect(response.headers.get("content-type")).toContain("text/html");
      expect({
        path,
        coop: response.headers.get("cross-origin-opener-policy"),
        coep: response.headers.get("cross-origin-embedder-policy"),
        corp: response.headers.get("cross-origin-resource-policy"),
      }).toEqual({
        path,
        coop: "same-origin",
        coep: "require-corp",
        corp: "same-origin",
      });
    }
  },
);

test(
  "starting Vite leaves process SIGTERM and stdin lifecycle listeners to the launcher",
  { timeout: 60_000 },
  async () => {
    const beforeSigterm = process.listeners("SIGTERM");
    const beforeStdinEnd = process.stdin.listeners("end");
    const preferred = await freePort();
    const server = await startViteDev({
      port: preferred,
      environmentId: "env-signal",
      instance: "signal",
      branch: "test",
    });
    closers.push(() => server.close());
    expect(process.listeners("SIGTERM")).toEqual(beforeSigterm);
    expect(process.stdin.listeners("end")).toEqual(beforeStdinEnd);
  },
);

test(
  "concurrent dev servers fall back to the next free port instead of failing",
  { timeout: 60_000 },
  async () => {
    const preferred = await freePort();
    const first = await startViteDev({
      port: preferred,
      environmentId: "env-a",
      instance: "a",
      branch: "test",
    });
    closers.push(() => first.close());
    const second = await startViteDev({
      port: preferred,
      environmentId: "env-b",
      instance: "b",
      branch: "test",
    });
    closers.push(() => second.close());
    expect(first.port).toBe(preferred);
    expect(second.port).not.toBe(preferred);
    expect(second.port).toBeGreaterThan(preferred);
    const response = await fetch(`http://127.0.0.1:${second.port}/`, {
      headers: { Accept: "text/html" },
    });
    expect(response.headers.get("content-type")).toContain("text/html");
  },
);
