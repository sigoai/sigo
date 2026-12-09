import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startCompanion, type Companion } from "../src/daemon.ts";

// ADR-0047 decision 8: a Desktop-hosted Companion boots only Environment, Terminals, Access (plus Inbox marks and
// notifications); Bots, the Pi engine, Skills disk sync, CLI agent detection, and the Live Preview listener start on first use.

let root: string;
let assets: string;
const running: Companion[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-companion-lazy-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><html><head></head><body></body></html>",
  );
});

afterEach(async () => {
  for (const companion of running.splice(0)) await companion.stop();
  rmSync(root, { recursive: true, force: true });
});

async function start(host: "desktop" | "cli", stateDirectory = join(root, "state")) {
  let cliProbes = 0;
  const started = await startCompanion({
    host,
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    modelAccess: {
      cliProbe: {
        async which() {
          cliProbes += 1;
          return undefined;
        },
        version: async () => undefined,
      },
    },
  });
  if (started.kind !== "started") throw new Error("Companion failed to start.");
  running.push(started.companion);
  const launch = started.companion.localWorkbenchUrl();
  const origin = launch.origin;
  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token: launch.searchParams.get("token") }),
  });
  const cookie = exchange.headers.get("set-cookie")?.split(";")[0] ?? "";
  const post = (path: string, body: unknown = {}) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
      body: JSON.stringify(body),
    });
  return {
    companion: started.companion,
    stateDirectory,
    post,
    cliProbes: () => cliProbes,
  };
}

describe("Desktop-hosted Companion lazy subsystems", () => {
  test("workbench APIs leave Bots, the Pi engine, Skills sync, CLI detection, and Live Preview untouched until first use", async () => {
    const { companion, stateDirectory, post, cliProbes } = await start("desktop");
    expect((await post("/api/terminals")).status).not.toBe(500);
    expect((await post("/api/layout", { coreId: "core-1" })).status).not.toBe(500);
    expect(existsSync(join(stateDirectory, "bots.sqlite"))).toBe(false);
    expect(existsSync(join(stateDirectory, "pi-engine.sqlite"))).toBe(false);
    expect(existsSync(join(stateDirectory, "skills"))).toBe(false);
    expect(cliProbes()).toBe(0);
    expect(companion.livePreviewOrigin()).toBeUndefined();

    // First Bot request initializes everything once and answers normally; later requests reuse it.
    const [first, second] = await Promise.all([post("/api/bots"), post("/api/bots")]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(existsSync(join(stateDirectory, "bots.sqlite"))).toBe(true);
    expect(existsSync(join(stateDirectory, "pi-engine.sqlite"))).toBe(true);
    expect(companion.livePreviewOrigin()).toMatch(/^http:\/\/127\.0\.0\.1:\d+/);
    const probes = cliProbes();
    expect(probes).toBeGreaterThan(0);
    expect((await post("/api/bots")).status).toBe(200);
    expect(cliProbes()).toBe(probes);
  });

  test("a Desktop-hosted Companion with Bot state from an earlier run starts it without waiting for a request", async () => {
    const stateDirectory = join(root, "state");
    const cli = await start("cli", stateDirectory);
    expect(existsSync(join(stateDirectory, "bots.sqlite"))).toBe(true);
    await cli.companion.stop();
    running.splice(0);

    const desktop = await start("desktop", stateDirectory);
    await expect.poll(() => desktop.companion.livePreviewOrigin()).toMatch(/^http:/);
    expect(desktop.cliProbes()).toBeGreaterThan(0);
  });
});
