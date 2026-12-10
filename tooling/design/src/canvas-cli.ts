import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

import { DESIGN_DIR } from "./boards.ts";
import { compareLive, preparePublish } from "./canvas-publish.ts";
import { CANVAS_SYNC_PATH, planCanvasSync, recordCanvasSync } from "./canvas-sync.ts";
import { checkDesign } from "./check.ts";

/** design CLI commands that keep the canvas artifact in step with the repo: sync, sync:record, publish:prepare, publish:compare. */
export const CANVAS_COMMANDS = ["sync", "sync:record", "publish:prepare", "publish:compare"];

export const CANVAS_USAGE =
  "sync [--json]|sync:record <version>|publish:prepare [--out dir] [--json]|publish:compare <live-dir> [--json] (all accept --root dir)";

type Parsed = { root: string; json: boolean; out?: string; positional: string[] };

function parse(args: string[], defaultRoot: string, fail: (message: string) => never): Parsed {
  const parsed: Parsed = { root: defaultRoot, json: false, positional: [] };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined || arg === "--") continue;
    if (arg === "--json") {
      parsed.json = true;
      continue;
    }
    if (arg === "--root" || arg === "--out") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) fail(`${arg} is missing a value`);
      if (arg === "--root") parsed.root = resolve(value);
      else parsed.out = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) fail(`Unknown argument ${arg}. Usage: ${CANVAS_USAGE}`);
    parsed.positional.push(arg);
  }
  return parsed;
}

export function runCanvasCommand(
  command: string,
  args: string[],
  defaultRoot: string,
  fail: (message: string) => never,
): void {
  const { root, json, out, positional } = parse(args, defaultRoot, fail);
  if (command === "sync") {
    // Lists board files whose content differs from the last canvas publish. Runs design:check first so nothing broken is published.
    const problems = checkDesign(root).filter((problem) => problem.level === "error");
    if (problems.length > 0) {
      for (const problem of problems) console.error(`  [${problem.check}] ${problem.message}`);
      fail("design:sync stopped: fix the errors above first (pnpm design:check).");
    }
    const plan = planCanvasSync(root);
    const dir = join(root, DESIGN_DIR);
    if (json) {
      console.log(
        JSON.stringify({
          version: plan.record.version,
          files: plan.changed.map((name) => ({ as: `project/${name}`, path: join(dir, name) })),
          remove: plan.removed.map((name) => `project/${name}`),
        }),
      );
      return;
    }
    console.log(`Canvas record version: ${plan.record.version ?? "(none yet)"}`);
    if (plan.changed.length === 0 && plan.removed.length === 0) {
      console.log("Canvas is up to date with the repo. Nothing to publish.");
    } else {
      console.log(
        `${plan.changed.length} changed and ${plan.removed.length} removed file(s) since the last publish:`,
      );
      for (const name of plan.changed) console.log(`  project/${name}`);
      for (const name of plan.removed) console.log(`  project/${name} (removed)`);
      console.log(
        "Publish them with pnpm design:publish:prepare (see the design-board skill, Publish to the Canvas).",
      );
    }
    console.log(
      "Token stylesheets are not in this list; they follow the canvas-stylesheets.json flow (design:check reports them as pending).",
    );
    return;
  }
  if (command === "sync:record") {
    const version = positional[0];
    if (!version) fail("Usage: sync:record <artifact-version-id> [--root dir]");
    const record = recordCanvasSync(root, version);
    console.log(
      `Recorded ${Object.keys(record.files).length} file hash(es) for canvas version ${version} in ${CANVAS_SYNC_PATH}.`,
    );
    return;
  }
  if (command === "publish:prepare") {
    // The tracked record leaves `url` out (ADR-0029 keeps private canvas addresses out of the repo); maintainers set it locally.
    const canvasUrl = process.env.SIGO_DESIGN_CANVAS_URL || undefined;
    const result = preparePublish(root, {
      ...(out === undefined ? {} : { out }),
      ...(canvasUrl === undefined ? {} : { canvasUrl }),
    });
    if (!result.ok) {
      for (const problem of result.problems) console.error(`  ${problem}`);
      fail("design:publish:prepare stopped: fix the problems above first (pnpm design:check).");
    }
    const { preparation } = result;
    if (json) {
      console.log(JSON.stringify(preparation));
      return;
    }
    const paths = Object.keys(preparation.files);
    console.log(
      `Canvas: ${preparation.canvas ?? "(no url in canvas-sync.json or SIGO_DESIGN_CANVAS_URL: publish is Unverified)"}`,
    );
    console.log(`Base version: ${preparation.baseVersion ?? "(none yet)"}`);
    if (paths.length === 0) {
      console.log("Canvas is up to date with the repo. Nothing to publish.");
      return;
    }
    console.log(`Staged ${paths.length} file(s) in ${preparation.stagingDir}:`);
    for (const path of paths) {
      const action = preparation.files[path] === null ? "remove" : "publish";
      console.log(
        `  ${action} ${path} (recorded ${preparation.recorded[path] ?? "never published"})`,
      );
    }
    console.log(
      "Next: read these paths from the canvas, run pnpm design:publish:compare <dir>, then publish (see the design-board skill).",
    );
    return;
  }
  if (command === "publish:compare") {
    const liveDir = positional[0];
    if (!liveDir) fail("Usage: publish:compare <live-dir> [--json] [--root dir]");
    const absolute = resolve(liveDir);
    if (!existsSync(absolute)) fail(`No such directory: ${absolute}`);
    const comparison = compareLive(root, absolute);
    if (json) {
      console.log(JSON.stringify(comparison));
    } else if (comparison.status === "match") {
      console.log(
        `Live canvas matches the record for ${comparison.compared.length} file(s); safe to publish.`,
      );
      if (comparison.alreadyPublished.length > 0) {
        console.log(
          `Already published (live equals the local file; skip them and run design:sync:record <live-version>): ${comparison.alreadyPublished.join(", ")}`,
        );
      }
    } else {
      console.log("Live canvas differs from the record; stop and report, do not publish:");
      for (const conflict of comparison.conflicts) {
        console.log(
          `  ${conflict.path}: recorded ${conflict.recorded ?? "never published"}, live ${conflict.live}`,
        );
      }
    }
    if (comparison.status === "conflict") process.exitCode = 1;
    return;
  }
  fail(`Unknown canvas command ${command}. Usage: ${CANVAS_USAGE}`);
}
