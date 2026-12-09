import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BOT_API_PATHS } from "@sigo/bots/contract";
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

/** Lets a boot-time background build (if any were started) reach CLI agent detection before asserting it never ran. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

/** Leaves `bots.sqlite` behind from a CLI-hosted run holding one Bot, optionally paused. */
async function seedBotState(stateDirectory: string, bot: "active" | "paused") {
  const cli = await start("cli", stateDirectory);
  const created = await cli.post(BOT_API_PATHS.create, {
    name: "Nova",
    preset: "issue-to-pr",
    avatar: { seed: 5, tone: 5 },
  });
  expect(created.status).toBe(200);
  if (bot === "paused") {
    const { bot: summary } = (await created.json()) as { bot: { id: string } };
    const paused = await cli.post(BOT_API_PATHS.update, { botId: summary.id, action: "pause" });
    if (paused.status !== 200) throw new Error(`Pausing the seeded Bot failed: ${paused.status}`);
  }
  await cli.companion.stop();
  running.splice(0);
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

    // First Bot request initializes the Bot runtime once and answers normally; later requests reuse it.
    const [first, second] = await Promise.all([post("/api/bots"), post("/api/bots")]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(existsSync(join(stateDirectory, "bots.sqlite"))).toBe(true);
    expect(existsSync(join(stateDirectory, "pi-engine.sqlite"))).toBe(true);
    const probes = cliProbes();
    expect(probes).toBeGreaterThan(0);
    expect((await post("/api/bots")).status).toBe(200);
    expect(cliProbes()).toBe(probes);
    // Live Preview is its own subsystem: a Bot list does not open its listener.
    expect(companion.livePreviewOrigin()).toBeUndefined();

    // A Live Preview route starts the listener (the malformed body is still rejected by the handler).
    expect((await post(BOT_API_PATHS.openPreview, {})).status).toBe(400);
    expect(companion.livePreviewOrigin()).toMatch(/^http:\/\/127\.0\.0\.1:\d+/);
  });

  test("a Live Preview page request starts only the Live Preview listener", async () => {
    const { companion, stateDirectory, cliProbes } = await start("desktop");
    const origin = companion.localWorkbenchUrl().origin;
    await fetch(`${origin}/preview/unknown`);
    expect(companion.livePreviewOrigin()).toMatch(/^http:\/\/127\.0\.0\.1:\d+/);
    expect(existsSync(join(stateDirectory, "bots.sqlite"))).toBe(false);
    expect(cliProbes()).toBe(0);
  });

  test("a cold boot with Bot state but no enabled Bot or Routine does not build the Bot runtime", async () => {
    const stateDirectory = join(root, "state");
    await seedBotState(stateDirectory, "paused");

    const desktop = await start("desktop", stateDirectory);
    await settle();
    expect(desktop.cliProbes()).toBe(0);
    expect(desktop.companion.livePreviewOrigin()).toBeUndefined();
    // It is still built on the first Bot request.
    expect((await desktop.post("/api/bots")).status).toBe(200);
    expect(desktop.cliProbes()).toBeGreaterThan(0);
  });

  test("a cold boot with an enabled Bot builds the Bot runtime without waiting for a request", async () => {
    const stateDirectory = join(root, "state");
    await seedBotState(stateDirectory, "active");

    const desktop = await start("desktop", stateDirectory);
    await expect.poll(() => desktop.cliProbes()).toBeGreaterThan(0);
    expect(desktop.companion.livePreviewOrigin()).toBeUndefined();
  });
});
