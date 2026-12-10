import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { readBoardSource } from "./board-source.ts";
import { readBoards, DESIGN_DIR } from "./boards.ts";
import { CANVAS_SYNC_PATH, planCanvasSync, recordCanvasSync } from "./canvas-sync.ts";
import { DESIGN_CHECKS, checkDesign } from "./check.ts";
import { compareOutput, planFixtures } from "./fixture-plan.ts";
import { generateDesign } from "./generate.ts";
import {
  LITERAL_BASELINE_PATH,
  countLiteralColors,
  findLiteralColors,
  shrinkLiteralBaseline,
} from "./literal-colors.ts";
import { readManifest } from "./manifest.ts";
import { renderShots } from "./render-shots.ts";
import { FIXED_THEME, customShot, renderStates } from "./shots.ts";

// Entry point for pnpm design:*: the repo root is fixed three levels above this file.
const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const [command, ...args] = process.argv.slice(2);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (command === "generate") {
  generateDesign(root, { format: join(root, "node_modules/.bin/oxfmt") });
  console.log(
    "Rewrote the generated sections of docs/design/README.md from docs/design/manifest.json, and re-exported docs/design/export/*.spec.md from the board sources.",
  );
} else if (command === "check") {
  let strict = false;
  let verbose = false;
  let checkRoot = root;
  const boardNames: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined || arg === "--") continue;
    if (arg === "--strict") strict = true;
    else if (arg === "--verbose") verbose = true;
    else if (arg === "--root") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) fail("--root is missing a value");
      checkRoot = resolve(value);
      index += 1;
    } else if (arg.startsWith("--")) {
      fail(`Unknown argument ${arg}. Usage: check [board…] [--verbose|--strict] [--root dir]`);
    } else {
      boardNames.push(arg);
    }
  }
  verbose = verbose || strict;
  if (boardNames.length > 0) {
    const { boards } = readBoards(checkRoot);
    const unknown = boardNames.filter((name) => !boards.some((board) => board.name === name));
    if (unknown.length > 0) fail(`No such boards: ${unknown.join(", ")}`);
  }
  const problems = checkDesign(
    checkRoot,
    DESIGN_CHECKS,
    boardNames.length > 0 ? { boardNames } : {},
  );
  const errors = problems.filter((problem) => problem.level === "error");
  const warnings = problems.filter((problem) => problem.level === "warning");
  if (warnings.length > 0) {
    console.warn(
      `design:check has ${warnings.length} notice(s)${strict ? " (they fail under --strict)" : " (pending, not a failure)"}:`,
    );
    const shown = verbose ? warnings : warnings.slice(0, 3);
    for (const problem of shown) console.warn(`  [${problem.check}] ${problem.message}`);
    if (shown.length < warnings.length) {
      console.warn(`  … ${warnings.length - shown.length} more, add --verbose to see them all`);
    }
  }
  if (errors.length > 0) {
    console.error(`design:check found ${errors.length} problem(s):`);
    for (const problem of errors) console.error(`  [${problem.check}] ${problem.message}`);
  }
  if (errors.length > 0 || (strict && warnings.length > 0)) process.exit(1);
  const scope = boardNames.length > 0 ? ` for ${boardNames.join(", ")}` : "";
  console.log(
    `design:check passed${scope} (${DESIGN_CHECKS.map((check) => check.name).join(", ")}).`,
  );
} else if (command === "render") {
  const usage =
    "Usage: render [board…] [--state axis=value]… [--theme theme] [--out dir]. Without --state, renders all states recorded in the manifest.";
  const positional: string[] = [];
  const state: Record<string, string> = {};
  let theme: string | undefined;
  let out: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) fail(`${arg} is missing a value. ${usage}`);
    index += 1;
    if (arg === "--state") {
      const [axis, ...rest] = value.split("=");
      if (!axis || rest.length === 0) fail(`--state must be written as axis=value: ${value}`);
      state[axis] = rest.join("=");
    } else if (arg === "--theme") theme = value;
    else if (arg === "--out") out = value;
    else fail(`Unknown argument ${arg}. ${usage}`);
  }
  const read = readManifest(root);
  if (!read.ok) fail(read.problems.join("\n"));
  const { boards } = readBoards(root);
  const unknown = positional.filter((name) => !boards.some((board) => board.name === name));
  if (unknown.length > 0) fail(`No such boards: ${unknown.join(", ")}`);
  const chosen =
    positional.length > 0 ? boards.filter((board) => positional.includes(board.name)) : boards;
  const custom = Object.keys(state).length > 0;
  if (custom && chosen.length !== 1) fail("--state can only be used with one board");
  const targets = chosen.flatMap((board) => {
    for (const axis of Object.keys(state)) {
      const known = board.axes.find((item) => item.name === axis);
      if (!known)
        fail(
          `${board.name} has no state axis ${axis}: ${board.axes.map((item) => item.name).join(", ")}`,
        );
      const axisValue = state[axis];
      if (axisValue === undefined || !known.options.includes(axisValue))
        fail(`${board.name} ${axis} has no value ${axisValue}: ${known.options.join(", ")}`);
    }
    const themes = theme ? [theme] : board.themes.length > 0 ? board.themes : [FIXED_THEME];
    const shots = custom
      ? themes.map((item) => customShot(state, item))
      : renderStates(board, read.manifest.entries).filter((shot) => !theme || shot.theme === theme);
    return shots.map((shot) => ({ board, shot }));
  });
  // Absolute paths are used as-is; relative paths are resolved against the repo root.
  const outDir = out === undefined ? undefined : resolve(root, out);
  const written = await renderShots(
    root,
    targets,
    outDir === undefined
      ? {}
      : { out: (target) => join(outDir, target.board.name, target.shot.file) },
  );
  const shown = (dir: string) => (relative(root, dir).startsWith("..") ? dir : relative(root, dir));
  const dirs = [...new Set(written.map((file) => shown(dirname(file))))];
  console.log(
    `Rendered ${written.length} image(s) (2×) to ${dirs.length === 1 ? dirs[0] : `${dirs.length} directories (${dirname(dirs[0] ?? "")}/<board>/)`}`,
  );
} else if (command === "fixtures") {
  const dryRun = args.includes("--dry-run");
  const positional: string[] = [];
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined || arg === "--dry-run") continue;
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (!["out", "gallery-origin"].includes(name))
        fail(
          `Unknown argument ${arg}. Usage: fixtures [board…] [--out dir] [--gallery-origin URL] [--dry-run]`,
        );
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) fail(`${arg} is missing a value`);
      options.set(name, value);
      index += 1;
    } else {
      positional.push(arg);
    }
  }
  const read = readManifest(root);
  if (!read.ok) fail(read.problems.join("\n"));
  const { boards } = readBoards(root);
  const unknown = positional.filter((name) => !boards.some((board) => board.name === name));
  if (unknown.length > 0) fail(`No such boards: ${unknown.join(", ")}`);
  const galleryOrigin = options.get("gallery-origin");
  const rows = planFixtures(boards, read.manifest.entries, {
    boardNames: positional,
    ...(galleryOrigin === undefined ? {} : { galleryOrigin }),
  });
  const outDir = options.get("out") ?? ".scratch/design-review";
  const absoluteOut = resolve(root, outDir);
  mkdirSync(absoluteOut, { recursive: true });
  const sideBySide = join(root, ".agents/skills/design-review/side-by-side.mjs");
  const lines = [
    "# Design comparison checklist",
    "",
    `Generated from manifest fixtures: ${rows.filter((row) => row.kind === "auto").length} row(s) can be compared automatically, ${rows.filter((row) => row.kind === "manual").length} row(s) need manual capture.`,
    "",
  ];
  const auto: string[] = [];
  const manual: string[] = [];
  let failed = 0;
  if (!dryRun) {
    // Board PNGs are build outputs: render them for the comparison rows first, so the right column reflects the current source.
    const seen = new Set<string>();
    const targets = rows.flatMap((row) => {
      const board = boards.find((candidate) => candidate.name === row.board);
      if (row.kind !== "auto" || !board || seen.has(row.boardShot)) return [];
      seen.add(row.boardShot);
      return [
        { board, shot: { file: basename(row.boardShot), state: row.state, theme: row.theme } },
      ];
    });
    if (targets.length > 0) await renderShots(root, targets);
  }
  for (const row of rows) {
    const label = `${row.board} · ${
      Object.entries(row.state)
        .map(([axis, value]) => `${axis}=${value}`)
        .join(", ") || "default"
    } · ${row.theme} · ${row.platform}`;
    if (row.kind === "auto") {
      const board = boards.find((candidate) => candidate.name === row.board);
      const output = compareOutput(absoluteOut, row);
      const relativeOutput = relative(root, output);
      if (dryRun) {
        auto.push(`- [ ] ${label}: pending automatic comparison (${row.url} → ${relativeOutput})`);
        continue;
      }
      if (row.url === undefined || row.selector === undefined) {
        fail(`Automatic comparison row is missing url or selector: ${label}`);
      }
      const command = [
        sideBySide,
        "--impl",
        row.url,
        "--board",
        join(root, row.boardShot),
        "--out",
        output,
        "--selector",
        row.selector,
        "--theme",
        row.theme === "fixed" ? "dark" : row.theme,
        "--title",
        label,
        ...(board?.size === undefined
          ? []
          : ["--size", `${board.size.width}x${board.size.height}`]),
      ];
      try {
        const output = execFileSync(process.execPath, command, { cwd: root, encoding: "utf8" });
        process.stdout.write(output);
        const diff = /^Diff:\s*(.+)$/m.exec(output)?.[1] ?? "not computed";
        auto.push(`- [x] ${label}: ${relativeOutput} (diff ${diff})`);
      } catch (error) {
        failed += 1;
        auto.push(
          `- [ ] ${label}: comparison failed (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    } else {
      manual.push(
        `- [ ] ${label}: ${row.note}${row.command === undefined ? "" : `; \`${row.command}\``}`,
      );
    }
  }
  lines.push(
    "## Automatic comparison",
    auto.length > 0 ? auto.join("\n") : "No rows can be compared automatically.",
    "",
    "## Manual capture needed",
    manual.length > 0 ? manual.join("\n") : "None.",
    "",
  );
  const planPath = join(absoluteOut, "plan.md");
  writeFileSync(planPath, `${lines.join("\n")}\n`);
  console.log(`Comparison checklist: ${planPath.slice(root.length + 1)}`);
  if (failed > 0) fail(`${failed} automatic comparison row(s) failed, see ${planPath}`);
} else if (command === "baseline") {
  const { boards } = readBoards(root);
  const current = Object.fromEntries(
    boards.map((board) => [
      board.name,
      countLiteralColors(findLiteralColors(readBoardSource(root, board.file))),
    ]),
  );
  const baseline = shrinkLiteralBaseline(root, current);
  const total = Object.values(baseline.boards)
    .flatMap((counts) => Object.values(counts))
    .reduce((sum, count) => sum + count, 0);
  console.log(`Tightened ${LITERAL_BASELINE_PATH}: ${total} legacy literal color(s) remain.`);
} else if (command === "sync") {
  // Lists board files whose content differs from the last canvas publish. Runs design:check first so nothing broken is published.
  const problems = checkDesign(root).filter((problem) => problem.level === "error");
  if (problems.length > 0) {
    for (const problem of problems) console.error(`  [${problem.check}] ${problem.message}`);
    fail("design:sync stopped: fix the errors above first (pnpm design:check).");
  }
  const plan = planCanvasSync(root);
  const dir = join(root, DESIGN_DIR);
  if (args.includes("--json")) {
    // Machine-readable input for publish_files (mode patch). Removed files are listed separately.
    console.log(
      JSON.stringify({
        version: plan.record.version,
        files: plan.changed.map((name) => ({ as: `project/${name}`, path: join(dir, name) })),
        remove: plan.removed.map((name) => `project/${name}`),
      }),
    );
    process.exit(0);
  }
  console.log(`Canvas record version: ${plan.record.version ?? "(none yet)"}`);
  if (plan.changed.length === 0 && plan.removed.length === 0) {
    console.log("Canvas is up to date with the repo. Nothing to publish.");
  } else {
    console.log("Publish these files to the canvas artifact (as project/<name>, mode patch):");
    for (const name of plan.changed) console.log(`  ${join(dir, name)}  →  project/${name}`);
    if (plan.removed.length > 0) {
      console.log("Remove these from the artifact (deleted in the repo):");
      for (const name of plan.removed) console.log(`  project/${name}`);
    }
    console.log("After a successful publish, run: pnpm design:sync:record <artifact-version-id>");
  }
  console.log(
    "Token stylesheets are not in this list; they follow the canvas-stylesheets.json flow (design:check reports them as pending).",
  );
} else if (command === "sync:record") {
  const version = args[0];
  if (!version) fail("Usage: sync:record <artifact-version-id>");
  const record = recordCanvasSync(root, version);
  console.log(
    `Recorded ${Object.keys(record.files).length} file hash(es) for canvas version ${version} in ${CANVAS_SYNC_PATH}.`,
  );
} else {
  console.error(
    "Usage: node tooling/design/src/cli.ts check [--verbose|--strict]|generate|render [board…] [--state axis=value]… [--theme theme] [--out dir]|baseline|fixtures [board…] [--out dir] [--gallery-origin URL] [--dry-run]|sync|sync:record <version>",
  );
  process.exit(2);
}
