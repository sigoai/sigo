// Pipeline state file: `<git common dir>/ticket-pipeline/<PARENT>.json`, shared across all worktrees.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { commonDir, headSha } from "../git.mjs";
import { reconcile, STATUSES } from "./pipeline.mjs";

const pipelineStateSchema = z.looseObject({
  parent: z.string(),
  base: z.string(),
  resolved: z.array(z.string()).optional(),
  tickets: z.array(
    z.looseObject({
      id: z.string(),
      status: z.enum(STATUSES),
      line: z.string(),
      stage: z.number().nullish(),
      tracker: z.string().optional(),
      verdict: z.string().optional(),
      plan: z.string().optional(),
      session: z.string().optional(),
      commit: z.string().optional(),
      note: z.string().optional(),
    }),
  ),
});

/** Invalid or missing state and invalid `set` arguments are CLI usage errors. */
export class StateError extends Error {}

export function stateFile(cwd, parent) {
  return join(commonDir(cwd), "ticket-pipeline", `${parent}.json`);
}

export function hasState(cwd, parent) {
  return existsSync(stateFile(cwd, parent));
}

export function loadState(cwd, parent) {
  const file = stateFile(cwd, parent);
  if (!existsSync(file))
    throw new StateError(`Missing state file ${file}; run pipeline plan first`);
  const contents = readFileSync(file, "utf8");
  let input;
  try {
    input = JSON.parse(contents);
  } catch (cause) {
    throw new StateError(`Invalid JSON in pipeline state file ${file}`, { cause });
  }
  const result = pipelineStateSchema.safeParse(input);
  if (!result.success) {
    const field = result.error.issues[0].path.join(".") || "root";
    throw new StateError(`Invalid pipeline state in ${file} at ${field}`, { cause: result.error });
  }
  for (const ticket of result.data.tickets) delete ticket.model;
  return result.data;
}

export function saveState(cwd, parent, state) {
  const file = stateFile(cwd, parent);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export function removeState(cwd, parent) {
  rmSync(stateFile(cwd, parent), { force: true });
}

/** Refreshes local state from tracker child tickets; records current HEAD as base on first plan. */
export function refreshState(cwd, tracker, parent, resolved = []) {
  const previous = hasState(cwd, parent) ? loadState(cwd, parent) : null;
  const state = reconcile(previous, tracker.children(parent), {
    parent,
    base: headSha(cwd),
    resolved,
  });
  saveState(cwd, parent, state);
  return state;
}
