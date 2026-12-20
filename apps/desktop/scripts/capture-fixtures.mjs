#!/usr/bin/env node
// Captures desktop-native component state matrix PNGs for `*.fixture.tsx` files using
// `nsh test --target macos` and `app.window(id).screenshot()`, then records them into the
// design shot store (`SIGO_DESIGN_SHOTS`, default `.scratch/design-shots`) for
// `pnpm design:conformance --record`.
//
// Usage:
//   pnpm --filter @sigo/desktop capture:fixtures [fixture.tsx ...] [--shots <dir>] [--headed]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { resolveNshBin } from "./nsh-cli.mjs";

const APP_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = dirname(dirname(APP_DIR));
const DEFAULT_DESIGN_SHOTS = ".scratch/design-shots";
const DESIGN_SHOTS_ENV = "SIGO_DESIGN_SHOTS";

function sanitizeShotToken(value) {
  return value.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function writeDesignShot(dir, shot, png) {
  const record = { board: shot.board, state: shot.state, theme: shot.theme ?? "fixed" };
  const boardDir = join(dir, sanitizeShotToken(record.board));
  mkdirSync(boardDir, { recursive: true });
  const axes = Object.entries(record.state)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([axis, value]) => `${sanitizeShotToken(axis)}-${sanitizeShotToken(value)}`);
  const stem = `${axes.length === 0 ? "default" : axes.join("__")}.${sanitizeShotToken(record.theme)}`;
  writeFileSync(join(boardDir, `${stem}.png`), png);
  writeFileSync(join(boardDir, `${stem}.json`), `${JSON.stringify(record, null, 2)}\n`);
}

function discoverFixtures(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...discoverFixtures(full));
    } else if (
      entry.name.endsWith(".fixture.tsx") &&
      /export\s+const\s+FIXTURE_BOARD\s*=/.test(readFileSync(full, "utf8"))
    ) {
      results.push(full);
    }
  }
  return results.sort((a, b) => a.localeCompare(b));
}

function parseConstExpr(source, name) {
  const pattern = new RegExp(
    `export\\s+const\\s+${name}\\s*=\\s*([\\s\\S]*?)(?:\\s+as\\s+const)?;`,
  );
  const match = pattern.exec(source);
  if (!match) return undefined;
  // Normalize unquoted JS object keys and trailing commas into strict JSON.
  const normalized = match[1]
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3')
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
  return JSON.parse(normalized);
}

export function readFixtureMetadata(fixturePath) {
  const source = readFileSync(fixturePath, "utf8");
  const board = parseConstExpr(source, "FIXTURE_BOARD");
  const windowId = parseConstExpr(source, "FIXTURE_WINDOW_ID") ?? "fixture";
  const size = parseConstExpr(source, "FIXTURE_SIZE") ?? { width: 1440, height: 900 };
  const themes = parseConstExpr(source, "FIXTURE_THEMES") ?? ["dark", "light"];
  const states = parseConstExpr(source, "FIXTURE_STATES") ?? [{}];
  if (typeof board !== "string" || board.length === 0) {
    throw new Error(`${fixturePath} must export FIXTURE_BOARD = "<BoardName>"`);
  }
  return { board, windowId, size, themes, states };
}

function parseArgs(argv) {
  const fixtures = [];
  let shotsDir = resolve(REPO_ROOT, process.env[DESIGN_SHOTS_ENV] ?? DEFAULT_DESIGN_SHOTS);
  let headed = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--headed") {
      headed = true;
      continue;
    }
    if (arg === "--shots") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("--shots requires a directory path");
      }
      shotsDir = resolve(REPO_ROOT, next);
      i += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    fixtures.push(resolve(REPO_ROOT, arg));
  }
  return {
    fixtures: fixtures.length > 0 ? fixtures : discoverFixtures(join(APP_DIR, "src")),
    shotsDir,
    headed,
  };
}

function main(argv) {
  if (process.platform !== "darwin") {
    console.error("desktop-native fixture capture requires macOS (`nsh test --target macos`).");
    return 1;
  }
  const { fixtures, shotsDir, headed } = parseArgs(argv);
  if (fixtures.length === 0) {
    console.error("No *.fixture.tsx files found under apps/desktop/src.");
    return 1;
  }

  const workDir = join(APP_DIR, ".nsh", "fixture-capture");
  const rawDir = join(workDir, "raw");
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(rawDir, { recursive: true });

  const jobs = [];
  const testLines = ['import { open, test } from "nsh/test";', ""];

  for (const fixturePath of fixtures) {
    const meta = readFixtureMetadata(fixturePath);
    const relEntry = relative(workDir, fixturePath).replaceAll("\\", "/");
    for (const state of meta.states) {
      for (const theme of meta.themes) {
        const index = jobs.length;
        const outFile = join(rawDir, `shot-${index}.png`);
        const relOut = relative(APP_DIR, outFile).replaceAll("\\", "/");
        const stateLabel =
          Object.entries(state)
            .map(([k, v]) => `${k}=${v}`)
            .join(" ") || "default";
        jobs.push({ board: meta.board, state, theme, outFile });
        testLines.push(
          `test(${JSON.stringify(`${meta.board} [${stateLabel}] (${theme})`)}, async () => {`,
          `  const app = await open(${JSON.stringify(relEntry)}, {`,
          `    width: ${meta.size.width},`,
          `    height: ${meta.size.height},`,
          `    colorScheme: ${JSON.stringify(theme)},`,
          `    reducedMotion: true,`,
          `    storage: {`,
          `      sigo_fixture_state: ${JSON.stringify(JSON.stringify(state))},`,
          `      sigo_fixture_theme: ${JSON.stringify(theme)},`,
          `    },`,
          `  });`,
          `  await app.window(${JSON.stringify(meta.windowId)}).screenshot(${JSON.stringify(relOut)});`,
          `});`,
          "",
        );
      }
    }
  }

  const driverFile = join(workDir, "capture.test.tsx");
  writeFileSync(driverFile, `${testLines.join("\n")}\n`);

  const nshBin = resolveNshBin(process.env);
  const args = [
    "test",
    "--target",
    "macos",
    ...(headed ? [] : ["--headless"]),
    relative(APP_DIR, driverFile),
  ];
  const run = spawnSync(nshBin, args, {
    cwd: APP_DIR,
    env: {
      ...process.env,
      CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || join(REPO_ROOT, "target"),
    },
    stdio: "inherit",
  });
  if (run.error) throw run.error;
  if ((run.status ?? 1) !== 0) {
    return run.status ?? 1;
  }

  for (const job of jobs) {
    if (!existsSync(job.outFile)) {
      console.error(`Expected screenshot was not written: ${job.outFile}`);
      return 1;
    }
    const png = readFileSync(job.outFile);
    writeDesignShot(shotsDir, { board: job.board, state: job.state, theme: job.theme }, png);
  }

  console.log(
    `Recorded ${jobs.length} desktop-native fixture screenshot(s) into ${relative(REPO_ROOT, shotsDir) || "."}.`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
