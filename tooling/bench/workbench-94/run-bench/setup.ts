// Build, permission, and mounted-topology preflight helpers for the 94-pane benchmark runner.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Page } from "@playwright/test";

import { readRuntimeTopology, readVerifiedDomTopology } from "../page-probe.ts";

const HERE = import.meta.dirname;
export const REPO_DIR = resolve(HERE, "../../../..");
export const K2P_CLI = resolve(HERE, "../../key-to-pixel/cli.ts");

export function verifyBuiltArtifacts(): void {
  const required = [
    "apps/desktop-electron/dist/main.js",
    "target/release/sigo",
    "apps/web/dist/index.html",
  ];
  const missing = required.filter((rel) => !existsSync(join(REPO_DIR, rel)));
  if (missing.length > 0) {
    throw new Error(
      `Missing built artifacts (${missing.join(", ")}). Run \`pnpm build:e2e\` in this checkout first.`,
    );
  }
  // Ensure Electron's first-run binary extraction completes before `launchDesktop` captures stdout of `require("electron")`.
  if (!process.env.SIGO_TEST_DESKTOP_EXECUTABLE) {
    execFileSync(process.execPath, ["-e", 'require("electron")'], {
      cwd: join(REPO_DIR, "apps/desktop-electron"),
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
}

export function verifyKeyToPixelPermissions(): void {
  execFileSync(process.execPath, [K2P_CLI, "preflight"], {
    cwd: REPO_DIR,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/**
 * Wait until every pane is mounted: before ADR-0049 every Tab keeps its DOM (count Tabs, cards, canvases, exit bars); with the
 * workbench runtime (SIGO-530) only the shown Tab has DOM and every live terminal is mounted in the runtime instead.
 */
export async function waitForMountedTopology(
  page: Page,
  expected: {
    readonly tabs: number;
    readonly panes: number;
    readonly liveCanvases: number;
    readonly exitBars: number;
  },
  timeoutMs = 45_000,
): Promise<Awaited<ReturnType<typeof readVerifiedDomTopology>>> {
  const deadline = Date.now() + timeoutMs;
  const read = async () => ({
    ...(await readVerifiedDomTopology(page)),
    ...(await readRuntimeTopology(page)),
  });
  let last = await read();
  while (
    last.runtimeMounted === null
      ? last.mountedTabPanels !== expected.tabs ||
        last.mountedPaneCards !== expected.panes ||
        last.mountedSurfaceCanvases !== expected.liveCanvases ||
        last.mountedExitBars !== expected.exitBars
      : last.runtimeMounted !== expected.liveCanvases
  ) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for ${expected.tabs} Tabs / ${expected.panes} panes (${expected.liveCanvases} canvases + ${expected.exitBars} exit bars); observed ${last.mountedTabPanels} Tabs / ${last.mountedPaneCards} panes (${last.mountedSurfaceCanvases} canvases + ${last.mountedExitBars} exit bars), runtime mounted ${last.runtimeMounted ?? "n/a"}.`,
      );
    }
    await new Promise((r) => setTimeout(r, 150));
    last = await read();
  }
  return last;
}

/** Terminals mounted right now: runtime-mounted (ADR-0049) or, before the runtime, live surface canvases in the DOM. */
export async function mountedTerminalCount(page: Page): Promise<number> {
  const { runtimeMounted } = await readRuntimeTopology(page);
  if (runtimeMounted !== null) return runtimeMounted;
  return (await readVerifiedDomTopology(page)).mountedSurfaceCanvases;
}

/** Background Presize settles in about 10 s for ~90 terminals (SIGO-530 notes): wait until no new address is presized for 3 s. */
export async function waitForPresizeSettled(page: Page, timeoutMs = 60_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let last = (await readRuntimeTopology(page)).presized;
  let stableSince = Date.now();
  while (Date.now() - stableSince < 3_000 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    const now = (await readRuntimeTopology(page)).presized;
    if (now !== last) {
      last = now;
      stableSince = Date.now();
    }
  }
  return last;
}
