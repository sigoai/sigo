#!/usr/bin/env node
// Capture native macOS Desktop screenshots for design conformance and side-by-side comparison:
//
//   pnpm design:capture [--mode fixtures|window] [--board <Board>] [--out .scratch/design-review]
//                       [--shots .scratch/design-shots] [--region x,y,w,h]
//
// - `--mode fixtures` (default): runs `apps/desktop/scripts/capture-fixtures.mjs` via
//   `nsh test --target macos` (`app.window(id).screenshot()`), recording component-state matrix
//   PNGs into `SIGO_DESIGN_SHOTS`.
// - `--mode window`: launches the packaged automation `Sigo.app` (`sigo.automation.v1`), locks
//   the window to 1440x900 @2x via `window.setSize`, exports full-window (or `--region`) PNGs via
//   `window.screenshot`, records them via `writeDesignShot`, and builds side-by-side comparisons.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_DESIGN_SHOTS,
  DESIGN_SHOTS_ENV,
  writeDesignShot,
} from "../design/src/design-shots.ts";
import { launchNativeDesktop } from "./desktop-native-fixture.ts";

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

type Region = { x: number; y: number; width: number; height: number };

type CliOptions = {
  mode: "fixtures" | "window";
  board: string;
  outDir: string;
  shotsDir: string;
  region?: Region;
};

function parseRegion(raw: string): Region {
  const parts = raw.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    console.error("Invalid --region; expected x,y,width,height");
    process.exit(2);
  }
  return { x: parts[0]!, y: parts[1]!, width: parts[2]!, height: parts[3]! };
}

function parseArgs(argv: readonly string[]): CliOptions {
  let mode: "fixtures" | "window" = "fixtures";
  let board = "DeskStateEmptyWork";
  let outDir = join(repo, ".scratch/design-review");
  let shotsDir = resolve(repo, process.env[DESIGN_SHOTS_ENV] ?? DEFAULT_DESIGN_SHOTS);
  let region: Region | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    const value = argv[i + 1];
    if (arg === "--mode") {
      if (value !== "fixtures" && value !== "window") {
        console.error("Usage: --mode must be 'fixtures' or 'window'");
        process.exit(2);
      }
      mode = value;
      i += 1;
    } else if (arg === "--board") {
      if (!value || value.startsWith("--")) {
        console.error("Usage: --board requires a board name");
        process.exit(2);
      }
      board = value;
      i += 1;
    } else if (arg === "--out") {
      if (!value || value.startsWith("--")) {
        console.error("Usage: --out requires a directory");
        process.exit(2);
      }
      outDir = resolve(repo, value);
      i += 1;
    } else if (arg === "--shots") {
      if (!value || value.startsWith("--")) {
        console.error("Usage: --shots requires a directory");
        process.exit(2);
      }
      shotsDir = resolve(repo, value);
      i += 1;
    } else if (arg === "--region") {
      if (!value || value.startsWith("--")) {
        console.error("Usage: --region requires x,y,width,height");
        process.exit(2);
      }
      region = parseRegion(value);
      i += 1;
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  return { mode, board, outDir, shotsDir, ...(region !== undefined && { region }) };
}

async function captureWindowMode(options: CliOptions): Promise<void> {
  mkdirSync(options.outDir, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), "sigo-desktop-capture-"));
  const session = await launchNativeDesktop(root);
  try {
    await session.client.windowSetSize({ width: 1440, height: 900, scale: 2 });
    const implPath = join(options.outDir, `${options.board}.window.dark.png`);
    await session.client.windowScreenshot({
      path: implPath,
      scale: 2,
      ...(options.region !== undefined && { region: options.region }),
    });
    writeDesignShot(
      options.shotsDir,
      {
        board: options.board,
        state: options.board === "DeskStateEmptyWork" ? { kind: "noCore" } : {},
        theme: "dark",
      },
      readFileSync(implPath),
    );
    const boardPng = join(
      repo,
      "docs/design/export",
      options.board,
      options.board === "DeskStateEmptyWork" ? "kind-noCore.dark.png" : "default.dark.png",
    );
    if (!existsSync(boardPng)) {
      execFileSync("pnpm", ["design:render", options.board], { cwd: repo, stdio: "inherit" });
    }
    if (existsSync(boardPng)) {
      execFileSync(
        "node",
        [
          join(repo, ".agents/skills/design-review/side-by-side.mjs"),
          "--impl",
          implPath,
          "--board",
          boardPng,
          "--out",
          join(options.outDir, `${options.board}.window.dark.compare.png`),
          "--title",
          `${options.board} - Desktop Native Window (1440x900 @2x)`,
        ],
        { cwd: repo, stdio: "inherit" },
      );
    }
  } finally {
    await session.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function captureFixturesMode(options: CliOptions): void {
  execFileSync(
    "node",
    [join(repo, "apps/desktop/scripts/capture-fixtures.mjs"), "--shots", options.shotsDir],
    { cwd: repo, stdio: "inherit" },
  );
  execFileSync(
    "pnpm",
    ["design:conformance", options.board, "--shots", options.shotsDir, "--out", options.outDir],
    { cwd: repo, stdio: "inherit" },
  );
}

const options = parseArgs(process.argv.slice(2));
if (options.mode === "window") {
  await captureWindowMode(options);
} else {
  captureFixturesMode(options);
}
