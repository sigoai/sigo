#!/usr/bin/env node
// Maintainer-only Sigo Multica ticket CLI: single-ticket lifecycle + multi-ticket pipeline state.
// External open-source contributors use GitHub Issues / PRs and do not need this tool.
//
//   check                                            Run full quality gate and record by tree hash
//   show     <ID> [--summary]                        Read a ticket (auto-resolves sigo workspace) as JSON or compact summary
//   evidence <ID> [--blocked]                        Validate evidence format only (no gate check, no tracker writes)
//   start    <ID> [--here | --on-main] [--dry-run] [--board <Board>]...
//                                                    Verify preconditions -> create/reuse worktree (or start on main) -> in_progress -> evidence template
//   close    <ID> [--in-review [--defer-check] | --blocked <reason>] [--dry-run] [--attachment <path>]...
//                                                    Verify commits/checks/evidence → check boxes → post comment → advance status → audit
//   audit    <ID>                                    Read-only ticket audit with numbered follow-up actions
//   land     <ID> [--branch <branch>]                Fast-forward merge ticket branch into main from primary checkout
//   cleanup  <ID> [--branch <branch>]                Archive evidence and remove merged worktree, branch, and pipeline state
//   pipeline plan  <PARENT> [--resolved SIGO-N]...   Build or refresh pipeline state from tracker child tickets
//   pipeline show  <PARENT>
//   pipeline changes <PARENT>                        List commits referencing tickets outside the parent scope
//   pipeline next  <PARENT>                          Print next startable tickets per line (or "All done")
//   pipeline set   <PARENT> <ID> key=value...
//   pipeline ready <PARENT> <ID>                     Exit 0 if prerequisites are released locally, else 1
//
// Exit codes: 0 success; 1 blocked / audit failed; 2 usage or state error.
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runCheck } from "../check/check.mjs";
import { git } from "./git.mjs";
import { criteriaOf, isTicketId, parentWarnings } from "./issue.mjs";
import { audit, Blocked, cleanup, close, land, start, validateEvidence } from "./lifecycle.mjs";
import {
  applySet,
  crossTicketCommits,
  isReleased,
  pickNext,
  renderTable,
} from "./pipeline/pipeline.mjs";
import { loadState, refreshState, saveState, StateError, stateFile } from "./pipeline/state.mjs";
import { designPreflight, isBoardName } from "./preflight.mjs";
import { createTracker } from "./tracker.mjs";

const USAGE = `Usage:
  ticket check
  ticket show <ID> [--summary]
  ticket evidence <ID> [--blocked]
  ticket start <ID> [--here | --on-main] [--dry-run] [--board <Board>]...
  ticket close <ID> [--in-review [--defer-check] | --blocked <reason>] [--dry-run] [--attachment <path>]...
  ticket audit <ID>
  ticket land|cleanup <ID> [--branch <branch>]
  ticket pipeline plan <PARENT> [--resolved SIGO-N]...
  ticket pipeline show|next <PARENT>
  ticket pipeline changes <PARENT>
  ticket pipeline preflight <PARENT> <Board>...
  ticket pipeline set <PARENT> <ID> key=value...
  ticket pipeline ready <PARENT> <ID>

  Attachment paths are relative to the checkout root and must be under .scratch/ticket/<ID>/.`;

const FLAGS = {
  check: { bool: [], value: [] },
  show: { bool: ["--summary"], value: [] },
  evidence: { bool: ["--blocked"], value: [] },
  start: { bool: ["--here", "--on-main", "--dry-run"], value: ["--board"] },
  close: {
    bool: ["--in-review", "--defer-check", "--dry-run"],
    value: ["--blocked", "--attachment"],
  },
  audit: { bool: [], value: [] },
  land: { bool: [], value: ["--branch"] },
  cleanup: { bool: [], value: ["--branch"] },
};
const ARITY = { check: 0, show: 1, evidence: 1, start: 1, close: 1, audit: 1, land: 1, cleanup: 1 };

/** Parses CLI argv into a command with its options, or an English usage error. */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command === "pipeline") return { command, rest };
  const spec = FLAGS[command];
  if (!spec) return { error: USAGE };
  const flags = new Set();
  const values = new Map();
  const positional = [];
  const boards = [];
  const attachments = [];
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (spec.value.includes(arg)) {
      const value = rest[++index];
      if (value === undefined || value.startsWith("--")) {
        return { error: `${arg} requires a value\n${USAGE}` };
      }
      if (arg === "--board") {
        if (!isBoardName(value)) return { error: `Invalid board name: ${value}\n${USAGE}` };
        boards.push(value);
      } else if (arg === "--attachment") attachments.push(value);
      else values.set(arg, value);
    } else if (spec.bool.includes(arg)) flags.add(arg);
    else if (arg.startsWith("--"))
      return { error: `${command} does not recognize ${arg}\n${USAGE}` };
    else positional.push(arg);
  }
  if (positional.length !== ARITY[command] || !positional.every(isTicketId)) {
    return { error: USAGE };
  }
  if (flags.has("--here") && flags.has("--on-main")) {
    return { error: `--here and --on-main are mutually exclusive\n${USAGE}` };
  }
  if (flags.has("--in-review") && values.has("--blocked")) {
    return { error: `--in-review and --blocked are mutually exclusive\n${USAGE}` };
  }
  if (flags.has("--defer-check") && !flags.has("--in-review")) {
    return { error: `--defer-check requires --in-review\n${USAGE}` };
  }
  return { command, id: positional[0], flags, values, boards, attachments };
}

function runPipeline([sub, parent, ...rest], { cwd, tracker, out }) {
  if (!sub || !isTicketId(parent)) throw new UsageError();
  if (sub === "preflight") {
    if (!rest.length || rest.some((board) => !isBoardName(board))) throw new UsageError();
    out(`Parent ${parent}\n${designPreflight(cwd, rest)}`);
    return 0;
  }
  if (sub === "plan") {
    const resolved = [];
    for (let index = 0; index < rest.length; index += 2) {
      if (rest[index] !== "--resolved" || !isTicketId(rest[index + 1])) throw new UsageError();
      resolved.push(rest[index + 1]);
    }
    out(renderTable(refreshState(cwd, tracker, parent, resolved), stateFile(cwd, parent)));
    for (const line of parentWarnings(tracker.get(parent))) out(`${line}\n`);
    return 0;
  }
  if (sub === "show") {
    out(renderTable(loadState(cwd, parent), stateFile(cwd, parent)));
    return 0;
  }
  if (sub === "changes" && rest.length === 0) {
    const state = loadState(cwd, parent);
    const log = git(cwd, ["log", "--no-merges", "--format=%h %s", `${state.base}..HEAD`]);
    const outside = crossTicketCommits(log, state);
    out(
      outside.length
        ? `${outside.join("\n")}\nExplain the reason for each out-of-scope commit during unified review.\n`
        : "No commits reference external tickets; commits without ticket IDs still require manual review.\n",
    );
    return 0;
  }
  if (sub === "next") {
    const { picks, waiting, finished } = pickNext(refreshState(cwd, tracker, parent));
    if (finished) {
      out("All done\n");
      return 0;
    }
    for (const ticket of picks) {
      out(`next ${ticket.id} line=${ticket.line}\n`);
    }
    for (const reason of waiting) out(`wait ${reason}\n`);
    return picks.length > 0 ? 0 : 1;
  }
  if (sub === "set") {
    const [id, ...pairs] = rest;
    if (!isTicketId(id) || pairs.length === 0) throw new UsageError();
    const state = loadState(cwd, parent);
    try {
      applySet(state, id, pairs);
    } catch (error) {
      throw new StateError(error.message);
    }
    saveState(cwd, parent, state);
    out(`${id}: ${pairs.join(" ")}\n`);
    return 0;
  }
  if (sub === "ready") {
    const [id] = rest;
    if (!isTicketId(id)) throw new UsageError();
    const state = loadState(cwd, parent);
    if (!state.tickets.some((ticket) => ticket.id === id)) {
      throw new StateError(`Ticket ${id} not found in pipeline state`);
    }
    return isReleased(state, id) ? 0 : 1;
  }
  throw new UsageError();
}

class UsageError extends Error {}

function formatTicketSummary(issue) {
  const labels = (issue.labels ?? []).map((label) =>
    typeof label === "string" ? label : label.name,
  );
  const meta = [
    `status=${issue.status ?? "unknown"}`,
    ...(issue.stage != null ? [`stage=${issue.stage}`] : []),
    ...(labels.length > 0 ? [`labels=${labels.join(",")}`] : []),
  ];
  const lines = [`${issue.identifier} [${meta.join(" ")}] ${issue.title ?? ""}`.trim()];
  const criteria = criteriaOf(issue.description ?? "");
  if (criteria.length > 0) {
    lines.push("Acceptance criteria:");
    for (const item of criteria) {
      lines.push(`- [${item.checked ? "x" : " "}] ${item.text}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** @returns {number} exit code */
export function main(argv, { cwd = process.cwd(), tracker, harnessStatus, out, err } = {}) {
  const write = out ?? ((text) => process.stdout.write(text));
  const warn = err ?? ((text) => process.stderr.write(text));
  const args = parseArgs(argv);
  if (args.error) {
    warn(`${args.error}\n`);
    return 2;
  }
  const dryRun = args.flags?.has("--dry-run") ?? false;
  const trackerOf = () => tracker ?? createTracker({ dryRun });
  try {
    switch (args.command) {
      case "check":
        return runCheck(cwd);
      case "show": {
        const issue = trackerOf().get(args.id);
        if (args.flags.has("--summary")) {
          write(formatTicketSummary(issue));
        } else {
          write(`${JSON.stringify(issue, null, 2)}\n`);
        }
        return 0;
      }
      case "evidence":
        write(
          `${validateEvidence(args.id, { cwd, tracker: trackerOf(), blocked: args.flags.has("--blocked") })}\n`,
        );
        return 0;
      case "start":
        write(
          `${start(args.id, {
            cwd,
            tracker: trackerOf(),
            here: args.flags.has("--here"),
            onMain: args.flags.has("--on-main"),
            boards: args.boards,
            ...(harnessStatus !== undefined ? { harnessStatus } : {}),
            log: (line) => warn(`${line}\n`),
          })}\n`,
        );
        warn(
          "Next: implement (iterate with pnpm check:affected), run pnpm check and targeted verification, commit, and fill .scratch/ticket/<ID>/evidence.md; then run `close` when every acceptance criterion is verified, or `close --in-review` when manual checks remain.\n",
        );
        return 0;
      case "close": {
        const report = close(args.id, {
          cwd,
          tracker: trackerOf(),
          inReview: args.flags.has("--in-review"),
          deferCheck: args.flags.has("--defer-check"),
          blocked: args.values.get("--blocked") ?? null,
          attachments: args.attachments,
        });
        write(report.text);
        return report.exitCode;
      }
      case "audit": {
        const report = audit(args.id, { cwd, tracker: trackerOf() });
        write(report.text);
        return report.exitCode;
      }
      case "land":
        write(`${land(args.id, { cwd, branch: args.values.get("--branch") })}\n`);
        warn("Next: ticket cleanup <ID>\n");
        return 0;
      case "cleanup":
        write(`${cleanup(args.id, { cwd, branch: args.values.get("--branch") })}\n`);
        return 0;
      case "pipeline":
        return runPipeline(args.rest, { cwd, tracker: trackerOf(), out: write });
    }
  } catch (error) {
    if (error instanceof UsageError) {
      warn(`${USAGE}\n`);
      return 2;
    }
    if (error instanceof Blocked) {
      warn(`✗ ${error.message}\n`);
      return 1;
    }
    if (error instanceof StateError) {
      warn(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
