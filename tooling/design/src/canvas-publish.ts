import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import { hashSource } from "./board-source.ts";
import { DESIGN_DIR } from "./boards.ts";
import { planCanvasSync, readCanvasSyncRecord } from "./canvas-sync.ts";
import { checkDesign } from "./check.ts";

/**
 * Prepares and guards a publish of the design boards to the canvas artifact. The CLI cannot reach the artifact itself
 * (that needs the agent's claude.ai session), so it stages the files for the agent's Artifact tool call and compares the
 * live copies the agent read back against the hashes recorded at the last publish.
 */

/** Published path of a synced file inside the canvas artifact. */
const published = (name: string) => `project/${name}`;

/** Ignored scratch folder in the repo; the default staging location lives under it. */
const SCRATCH_DIR = ".scratch";
const DEFAULT_STAGING = `${SCRATCH_DIR}/canvas-publish`;

export type PublishPreparation = {
  /** Canvas artifact address from the sync record, else from `SIGO_DESIGN_CANVAS_URL`; null when neither is set. */
  canvas: string | null;
  /** Artifact version recorded at the last publish. */
  baseVersion: string | null;
  /** Directory holding `project/<file>`; pass it as the Artifact tool's `root`. */
  stagingDir: string;
  /** Artifact `files` map: published path -> staged source path, or null to remove the file from the artifact. */
  files: Record<string, string | null>;
  /** Published path -> hash recorded at the last publish (null when the file was never published). */
  recorded: Record<string, string | null>;
};

export type PreparePublishResult =
  | { ok: true; preparation: PublishPreparation }
  | { ok: false; problems: string[] };

/** Resolves the staging directory; a directory inside the repo must sit under the ignored `.scratch` folder. */
function stagingDirFor(root: string, out: string | undefined): string | { problem: string } {
  const dir = resolve(root, out ?? DEFAULT_STAGING);
  const inRepo = relative(root, dir);
  const insideRepo = inRepo === "" || (!inRepo.startsWith("..") && !isAbsolute(inRepo));
  if (insideRepo && !`${inRepo}/`.startsWith(`${SCRATCH_DIR}/`)) {
    return {
      problem: `Staging directory ${dir} is inside the repo but not under ${SCRATCH_DIR}/; choose an ignored or outside path so nothing tracked is written.`,
    };
  }
  return dir;
}

/**
 * Runs design:check, then stages the files that changed since the last publish as `project/<file>`.
 * Adding a board also stages `canvas.json`, so the canvas index carries the new board.
 */
export function preparePublish(
  root: string,
  options: { out?: string; canvasUrl?: string } = {},
): PreparePublishResult {
  const errors = checkDesign(root).filter((problem) => problem.level === "error");
  if (errors.length > 0) {
    return {
      ok: false,
      problems: errors.map((problem) => `[${problem.check}] ${problem.message}`),
    };
  }
  const stagingDir = stagingDirFor(root, options.out);
  if (typeof stagingDir !== "string") return { ok: false, problems: [stagingDir.problem] };

  const plan = planCanvasSync(root);
  const names = new Set(plan.changed);
  const addsBoard = plan.changed.some(
    (name) => name.endsWith(".dc.html") && plan.record.files[name] === undefined,
  );
  if (addsBoard && existsSync(join(root, DESIGN_DIR, "canvas.json"))) names.add("canvas.json");
  const staged = [...names].sort();

  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(join(stagingDir, "project"), { recursive: true });
  const files: Record<string, string | null> = {};
  const recorded: Record<string, string | null> = {};
  for (const name of staged) {
    const target = join(stagingDir, published(name));
    copyFileSync(join(root, DESIGN_DIR, name), target);
    files[published(name)] = target;
    recorded[published(name)] = plan.record.files[name] ?? null;
  }
  for (const name of plan.removed) {
    files[published(name)] = null;
    recorded[published(name)] = plan.record.files[name] ?? null;
  }
  return {
    ok: true,
    preparation: {
      canvas: plan.record.url ?? options.canvasUrl ?? null,
      baseVersion: plan.record.version,
      stagingDir,
      files,
      recorded,
    },
  };
}

export type LiveConflict = { path: string; recorded: string | null; live: string };

export type LiveComparison = {
  status: "match" | "conflict";
  /** Published paths found in the live directory, sorted. */
  compared: string[];
  /**
   * Live files that differ from the record but already equal the local file: someone published this change without
   * running sync:record. Nothing is overwritten by publishing them; record the live version instead.
   */
  alreadyPublished: string[];
  /** Live files that differ from both the record and the local file, or that the record has never published. */
  conflicts: LiveConflict[];
};

/** Hash of the local design file behind a published path, or null when the repo has no such file. */
function localHash(root: string, name: string): string | null {
  const path = join(root, DESIGN_DIR, name);
  return existsSync(path) ? hashSource(readFileSync(path)) : null;
}

/**
 * Compares live canvas files the agent read back (saved as `<dir>/project/<file>`, or flat in `<dir>`) with the hashes
 * recorded at the last publish. A difference that is not already the local file means the canvas changed outside this
 * repo: stop and report.
 */
export function compareLive(root: string, liveDir: string): LiveComparison {
  const dir = existsSync(join(liveDir, "project")) ? join(liveDir, "project") : liveDir;
  const record = readCanvasSyncRecord(root);
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const alreadyPublished: string[] = [];
  const conflicts: LiveConflict[] = [];
  for (const name of names) {
    const live = hashSource(readFileSync(join(dir, name)));
    const recorded = record.files[name] ?? null;
    if (live === recorded) continue;
    if (live === localHash(root, name)) alreadyPublished.push(published(name));
    else conflicts.push({ path: published(name), recorded, live });
  }
  return {
    status: conflicts.length === 0 ? "match" : "conflict",
    compared: names.map(published),
    alreadyPublished,
    conflicts,
  };
}
