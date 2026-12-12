// Single read/write entrypoint for Multica.
// Write commands always pass --no-start (preventing automatic agent dispatch) and stream bodies via stdin.
// In dryRun mode, writes only print to stderr while reads execute normally. Tests inject a stub `run`.
import { execFileSync } from "node:child_process";
import process from "node:process";

/** @typedef {(args: string[], input?: string, cwd?: string) => string} Run */

const WORKSPACE_SLUG = "sigo";

/**
 * The local default Multica workspace may not be `sigo`, which causes issue lookups to fail with "not found".
 * Resolves the `sigo` workspace ID once when `MULTICA_WORKSPACE_ID` is unset; otherwise respects caller env.
 * @param {NodeJS.ProcessEnv} env
 * @param {() => {id: string, slug: string}[]} list output of `multica workspace list`
 */
export function workspaceEnv(env, list) {
  if (env.MULTICA_WORKSPACE_ID) return env;
  const workspace = list().find((item) => item.slug === WORKSPACE_SLUG);
  if (!workspace) throw new Error(`No multica workspace found with slug "${WORKSPACE_SLUG}"`);
  return { ...env, MULTICA_WORKSPACE_ID: workspace.id };
}

/** @type {NodeJS.ProcessEnv | undefined} */
let resolvedEnv;

function multicaEnv() {
  resolvedEnv ??= workspaceEnv(process.env, () =>
    JSON.parse(
      execFileSync("multica", ["workspace", "list", "--output", "json"], { encoding: "utf8" }),
    ),
  );
  return resolvedEnv;
}

/** @type {Run} */
function runMultica(args, input, cwd) {
  return execFileSync("multica", args, {
    encoding: "utf8",
    env: multicaEnv(),
    cwd,
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

/**
 * @param {{run?: Run, dryRun?: boolean, log?: (line: string) => void}} [options]
 */
export function createTracker({
  run = runMultica,
  dryRun = false,
  log = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  const read = (args) => JSON.parse(run([...args, "--output", "json"]));
  const write = (args, input, cwd) => {
    if (dryRun) {
      log(
        `[dry-run] multica ${args.join(" ")}${input === undefined ? "" : `  <<stdin ${input.length} chars>>`}`,
      );
      return;
    }
    if (cwd) run(args, input, cwd);
    else run(args, input);
  };

  return {
    dryRun,
    /** Ticket details; `id` may be SIGO-<n> or a UUID. */
    get: (id) => read(["issue", "get", id]),
    /** `{stages:[{stage, issues}], unstaged}`, returned in raw tracker shape. */
    children: (id) => read(["issue", "children", id]),
    /** Comments array; accepts either a bare array or `{comments}`. */
    comments: (id) => {
      const data = read(["issue", "comment", "list", id, "--compact"]);
      return Array.isArray(data) ? data : (data.comments ?? []);
    },
    setStatus: (id, status) => write(["issue", "status", id, status, "--no-start"]),
    setDescription: (id, description) =>
      write(["issue", "update", id, "--description-stdin", "--no-start"], description),
    addComment: (id, content, { attachments = [], cwd } = {}) =>
      write(
        [
          "issue",
          "comment",
          "add",
          id,
          "--content-stdin",
          ...attachments.flatMap((path) => ["--attachment", path]),
        ],
        content,
        cwd,
      ),
  };
}

/** Parent ticket identifier, or null if standalone. */
export function parentOf(tracker, issue) {
  return issue.parent_issue_id ? tracker.get(issue.parent_issue_id).identifier : null;
}

/** Flat list of all child tickets under a parent ticket. */
export function childrenOf(tracker, id) {
  const data = tracker.children(id);
  return [...(data.stages ?? []).flatMap((group) => group.issues), ...(data.unstaged ?? [])];
}
