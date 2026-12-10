#!/usr/bin/env node
// Capture live DeskShell workbench screenshots (dark expanded, light expanded, dark collapsed)
// against an isolated herdr-core and generate side-by-side comparisons against rendered board PNGs.
//
//   pnpm design:capture [--out .scratch/design-review]
//
// Each screenshot is also recorded in the design shot store for `pnpm design:conformance` (SIGO_DESIGN_SHOTS, default
// .scratch/design-shots) as the DeskShell web state it shows.
//
// Requires `hc` on PATH (or SIGO_TEST_HC) and a recent `pnpm build:test` build.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

import { DEFAULT_DESIGN_SHOTS, DESIGN_SHOTS_ENV } from "../design/src/design-shots.ts";
import { layoutRpc } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment } from "./local-environment.ts";

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function parseOutDir(argv: readonly string[]): string {
  const index = argv.indexOf("--out");
  if (index === -1) return join(repo, ".scratch/design-review");
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    console.error("Usage: pnpm design:capture [--out <dir>]");
    process.exit(2);
  }
  return resolve(repo, value);
}

function resolveHc(): string {
  if (process.env.SIGO_TEST_HC) return process.env.SIGO_TEST_HC;
  try {
    return execFileSync("which", ["hc"], { encoding: "utf8" }).trim();
  } catch {
    console.error("Could not find `hc` on PATH. Install herdr-core or set SIGO_TEST_HC.");
    process.exit(1);
  }
}

const PROBE = String.raw`
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in sys.stdin:
    c = line.strip()
    if c == 'a':
        report('state=blocked:app=claude:kind=question')
        print('\nSIGO-22 merged into the integration branch 5a993123.\nStandards and Spec reviews running in parallel.\n\n? Record them as unverified items and move to done?\n  > 1 Record as unverified, move to done\n    2 Wait for me to finish testing\n', flush=True)
    elif c == 'w':
        report('state=working:app=claude')
        print('\nReviewing MR #769...\n', flush=True)
    elif c == 'd':
        report('state=done:app=claude')
        print('\nAudit complete.\n', flush=True)
    elif c == 's':
        print('\n$ git status\nOn branch feat/desk-shell\nnothing to commit, working tree clean\n', flush=True)
    elif c == 'v':
        print('\nVITE v7.1.3 ready in 412 ms\n  -> Local: http://127.0.0.1:5173/\n', flush=True)
`;

const SHOTS = [
  {
    name: "DeskShell__expanded.dark",
    theme: "dark" as const,
    collapsed: false,
    title: "DeskShell - Dark (Expanded, bots=off)",
    board:
      "docs/design/export/DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__sidebarCollapsed-false__bots-off.dark.png",
  },
  {
    name: "DeskShell__expanded.light",
    theme: "light" as const,
    collapsed: false,
    title: "DeskShell - Light (Expanded, bots=off)",
    board:
      "docs/design/export/DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__sidebarCollapsed-false__bots-off.light.png",
  },
  {
    name: "DeskShell__collapsed.dark",
    theme: "dark" as const,
    collapsed: true,
    title: "DeskShell - Dark (Collapsed, bots=off)",
    board:
      "docs/design/export/DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__sidebarCollapsed-true__bots-off.dark.png",
  },
];

const outDir = parseOutDir(process.argv.slice(2));
process.env[DESIGN_SHOTS_ENV] ??= join(repo, DEFAULT_DESIGN_SHOTS);
const hc = resolveHc();
mkdirSync(outDir, { recursive: true });

if (SHOTS.some(({ board }) => !existsSync(join(repo, board)))) {
  console.log("Rendering DeskShell board PNGs...");
  execFileSync("pnpm", ["design:render", "DeskShell"], { cwd: repo, stdio: "inherit" });
}

const root = mkdtempSync("/tmp/sigo-design-capture-");
const socket = join(root, "core.sock");
const env = {
  PATH: process.env.PATH ?? "",
  HOME: root,
  HC_SOCKET: socket,
  XDG_RUNTIME_DIR: root,
  XDG_CONFIG_HOME: root,
  XDG_STATE_HOME: root,
  XDG_DATA_HOME: root,
  XDG_CACHE_HOME: root,
};
const core = (...args: string[]) =>
  execFileSync(hc, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });

let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

try {
  core("server", "start");
  writeFileSync(join(root, "probe.py"), PROBE);
  const run = (name: string) =>
    (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          name,
          "--json",
          "python3",
          "-u",
          join(root, "probe.py"),
        ),
      ) as { address: string }
    ).address;

  const claude = run("sigo-13-wrap-up");
  const zsh = run("zsh-main");
  const dev = run("pnpm-dev-web");
  const review = run("review-mr-769");
  const audit = run("audit-shell");

  await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  const send = (terminal: string, text: string) => core("keys", terminal, text, "enter");
  send(claude, "a");
  send(zsh, "s");
  send(dev, "v");
  send(review, "w");
  send(audit, "d");

  await layoutRpc(socket, "doc.set", {
    version: 0,
    value: {
      spaces: [
        {
          id: "sp-sigo",
          name: "sigo",
          folder: root,
          tabs: [
            {
              id: "tb-1",
              name: "SIGO-13 wrap-up",
              root: {
                type: "row",
                id: "tb-1",
                children: [
                  {
                    id: "p-claude",
                    type: "block",
                    size: { weight: 1.35 },
                    content: { terminal: claude },
                  },
                  {
                    type: "column",
                    id: "col-right",
                    size: { weight: 1 },
                    children: [
                      { id: "p-zsh", type: "block", content: { terminal: zsh } },
                      { id: "p-dev", type: "block", content: { terminal: dev } },
                    ],
                  },
                ],
              },
            },
            {
              id: "tb-2",
              name: "Review MR 769",
              root: {
                type: "row",
                id: "tb-2",
                children: [{ id: "p-review", type: "block", content: { terminal: review } }],
              },
            },
          ],
        },
        {
          id: "sp-edgex",
          name: "edgex-web",
          folder: root,
          tabs: [
            {
              id: "tb-3",
              name: "Audit",
              root: {
                type: "row",
                id: "tb-3",
                children: [{ id: "p-audit", type: "block", content: { terminal: audit } }],
              },
            },
          ],
        },
      ],
    },
  });

  local = await startLocalEnvironment({ root, coreSocket: socket });
  browser = await chromium.launch();

  for (const shot of SHOTS) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: shot.theme,
    });
    const page = await context.newPage();
    await local.signIn(page);
    await page.goto(local.href);
    await page.locator('[data-slot="pane-card"]').first().waitFor({ state: "visible" });
    await page.locator('[data-slot="pane-attention"]').waitFor({ state: "visible" });
    if (shot.collapsed) {
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      await page.locator('[data-slot="space-breadcrumb"]').waitFor({ state: "visible" });
    }
    await page.waitForTimeout(500);
    const implPath = join(outDir, `${shot.name}.png`);
    const comparePath = join(outDir, `${shot.name}.compare.png`);
    await page.screenshot({ path: implPath });
    await recordDesignShot(page, {
      board: "DeskShell",
      state: {
        focus: "claude",
        paneLayout: "split",
        claudeView: "terminal",
        requestMode: "options",
        platform: "web",
        // Signed in to a local account with no Bots: the sidebar shows only New Bot.
        bots: "empty",
        sidebarCollapsed: String(shot.collapsed),
      },
      theme: shot.theme,
    });
    await context.close();

    execFileSync(
      "node",
      [
        join(repo, ".agents/skills/design-review/side-by-side.mjs"),
        "--impl",
        implPath,
        "--board",
        join(repo, shot.board),
        "--out",
        comparePath,
        "--title",
        shot.title,
      ],
      { cwd: repo, stdio: "inherit" },
    );
  }
} finally {
  await browser?.close();
  await local?.dispose();
  try {
    core("server", "stop");
  } catch {
    // Core may already have exited if startup failed.
  }
  rmSync(root, { recursive: true, force: true });
}
