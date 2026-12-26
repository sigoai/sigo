// Single-ticket lifecycle: start → implement, commit, fill evidence → close (or close --in-review) →
// land → cleanup.
// Each step inspects current state and skips completed actions so re-runs are idempotent.
// Unmet preconditions throw Blocked with the next action in the message.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { z } from "zod";

import { checkProof, quickCheckProof } from "../check/check.mjs";
import { auditTicket, formatAudit } from "./audit.mjs";
import {
  checkEvidence,
  evidenceTemplate,
  formatPlaywrightSummary,
  headingOf,
  parseHarnessStatus,
  renderEvidence,
  unverified,
} from "./evidence.mjs";
import {
  MAIN_BRANCH,
  currentBranch,
  dirtyPaths,
  git,
  headSha,
  isAncestor,
  listPaths,
  localBranches,
  mainRoot,
  ticketCommits,
  toplevel,
  worktreeOf,
} from "./git.mjs";
import { applyVerdicts, blockersOf, criteriaOf, startProblems } from "./issue.mjs";
import { hasState, loadState, removeState, saveState } from "./pipeline/state.mjs";
import { designPreflight, ticketPreflight } from "./preflight.mjs";
import { leftoversOf, processTable } from "./processes.mjs";
import { childrenOf, parentOf } from "./tracker.mjs";

export class Blocked extends Error {}

const WORKTREE_MANAGER = ".agents/skills/worktree/worktree-manager.sh";
const HARNESS_CLI = "tooling/harness/cli.mjs";
const HARNESS_TIMEOUT_MS = 10_000;
const onMainMetaSchema = z.object({ base: z.string().min(1) });

function defaultHarnessStatus(dir) {
  const script = join(dir, HARNESS_CLI);
  if (!existsSync(script)) return null;
  const result = spawnSync(process.execPath, [script, "status", "--json"], {
    cwd: dir,
    encoding: "utf8",
    timeout: HARNESS_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr?.trim() || `exit code ${result.status}`;
    throw new Error(`harness status --json failed (${detail})`);
  }
  let raw;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    throw new Error("harness status --json returned invalid JSON");
  }
  const parsed = parseHarnessStatus(raw);
  if (!parsed) throw new Error("harness status --json returned invalid payload");
  return parsed;
}

function resolveHarnessStatus(dir, harnessStatus, log) {
  if (harnessStatus === null) return null;
  try {
    const raw = typeof harnessStatus === "function" ? harnessStatus(dir) : harnessStatus;
    if (raw == null) return null;
    const parsed = parseHarnessStatus(raw);
    if (!parsed) {
      log("Harness status unavailable; skipping verification plan pre-fill (invalid payload)");
      return null;
    }
    return parsed;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Harness status unavailable; skipping verification plan pre-fill (${message})`);
    return null;
  }
}

/** Evidence file path: `<checkout root>/.scratch/ticket/<ID>/evidence.md` (`.scratch` is gitignored). */
export function evidencePath(dir, id) {
  return join(dir, ".scratch", "ticket", id, "evidence.md");
}

function onMainMetaPath(dir, id) {
  return join(dir, ".scratch", "ticket", id, "on-main.json");
}

function readOnMainBase(dir, id) {
  const file = onMainMetaPath(dir, id);
  if (!existsSync(file)) return null;
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Blocked(
      `Invalid on-main metadata at ${file}; remove it and re-run start ${id} --on-main`,
    );
  }
  const parsed = onMainMetaSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Blocked(
      `Invalid on-main metadata at ${file}; remove it and re-run start ${id} --on-main`,
    );
  }
  return parsed.data.base;
}

/** Validates evidence format only; does not check quality gates or modify the tracker. */
export function validateEvidence(id, { cwd, tracker, blocked = false }) {
  const dir = toplevel(cwd);
  const file = evidencePath(dir, id);
  if (!existsSync(file)) throw new Blocked(`Evidence file missing: ${file}; run start first`);
  const issue = tracker.get(id);
  const parent = parentOf(tracker, issue);
  const siblings = parent ? childrenOf(tracker, parent).map((child) => child.identifier) : [];
  const { problems } = checkEvidence(readFileSync(file, "utf8"), {
    id,
    criteria: criteriaOf(issue.description),
    siblings,
    blocked,
  });
  if (problems.length) {
    throw new Blocked(
      `Evidence ${file} needs fixes:\n${problems.map((line) => `- ${line}`).join("\n")}`,
    );
  }
  return `✓ ${id} evidence format valid: ${file}`;
}

export function branchFor(id) {
  return `feat/${id.toLowerCase()}`;
}

function defaultCreateWorktree(root, branch) {
  const out = execFileSync("bash", [join(root, WORKTREE_MANAGER), "create", branch, MAIN_BRANCH], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return out.trim().split("\n").at(-1);
}

function defaultRemoveWorktree(root, dir) {
  execFileSync("bash", [join(root, WORKTREE_MANAGER), "remove", dir], {
    cwd: root,
    stdio: ["ignore", 2, 2],
  });
}

function defaultInstall(dir) {
  execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: dir, stdio: ["ignore", 2, 2] });
}

function blockerStatuses(tracker, issue) {
  const statuses = new Map();
  for (const key of blockersOf(issue)) {
    try {
      statuses.set(key, tracker.get(key).status);
    } catch {
      statuses.set(key, undefined);
    }
  }
  return statuses;
}

/**
 * Checks start preconditions -> prepares worktree (or stays on main) -> moves ticket to in_progress -> generates evidence template.
 * Returns the checkout root path.
 * `here`: work in the current checkout (non-main branch), e.g., pipeline child tickets sharing a parent worktree.
 * `onMain`: work directly on `main` without creating a worktree; rejects non-main branches.
 */
export function start(
  id,
  {
    cwd,
    tracker,
    here = false,
    onMain = false,
    boards = [],
    createWorktree = defaultCreateWorktree,
    install = defaultInstall,
    harnessStatus = defaultHarnessStatus,
    log = () => {},
  },
) {
  if (here && onMain) {
    throw new Blocked("--here and --on-main are mutually exclusive");
  }
  const issue = tracker.get(id);
  const problems = startProblems(issue, blockerStatuses(tracker, issue));
  if (problems.length > 0) {
    throw new Blocked(`${id} cannot start:\n${problems.map((line) => `- ${line}`).join("\n")}`);
  }

  const reportPreflight = (root) => {
    const { boards: mentioned, plan, designReview } = ticketPreflight(root, issue);
    const affected = [...new Set([...boards, ...mentioned])];
    if (affected.length) log(designPreflight(root, affected).trimEnd());
    else if (designReview) {
      log(
        "Locate affected boards in the design index, then run `ticket pipeline preflight <ID> <Board>` to check reference renders.",
      );
    }
    const needsPlan = plan || affected.length > 0;
    if (needsPlan) {
      log(
        "Record the verification collector, availability, and required devices or reference images in your starting evidence.",
      );
    }
    return needsPlan;
  };

  if (onMain) {
    const dir = toplevel(cwd);
    const branch = currentBranch(dir);
    if (branch !== MAIN_BRANCH) {
      throw new Blocked(
        `--on-main requires ${MAIN_BRANCH} (current branch: ${branch || "detached HEAD"}); switch to ${MAIN_BRANCH} or omit --on-main`,
      );
    }
  }

  if (tracker.dryRun) {
    reportPreflight(toplevel(cwd));
    const planned =
      here || onMain
        ? toplevel(cwd)
        : (worktreeOf(mainRoot(cwd), ticketBranch(mainRoot(cwd), id)) ??
          `<new worktree ${ticketBranch(mainRoot(cwd), id)}>`);
    if (issue.status !== "in_progress") tracker.setStatus(id, "in_progress");
    log(`[dry-run] checkout ${planned}; evidence template ${evidencePath(planned, id)}`);
    return planned;
  }

  let dir;
  if (onMain) {
    dir = toplevel(cwd);
  } else if (here) {
    dir = toplevel(cwd);
    if (currentBranch(dir) === MAIN_BRANCH) {
      throw new Blocked(
        `--here cannot start on ${MAIN_BRANCH}; switch to a ticket branch or omit --here`,
      );
    }
  } else {
    const root = mainRoot(cwd);
    const branch = ticketBranch(root, id);
    dir = worktreeOf(root, branch);
    if (dir) log(`Reusing worktree ${dir}`);
    else dir = createWorktree(root, branch);
    if (!existsSync(join(dir, "node_modules"))) install(dir);
  }

  const plan = reportPreflight(dir);
  if (issue.status !== "in_progress") tracker.setStatus(id, "in_progress");

  const file = evidencePath(dir, id);
  if (!existsSync(file)) {
    const resolvedHarness = resolveHarnessStatus(dir, harnessStatus, log);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(
      file,
      evidenceTemplate(id, criteriaOf(issue.description), {
        plan,
        harnessStatus: resolvedHarness,
      }),
    );
    log(`Evidence template created at ${file}`);
  }
  if (onMain) {
    const metaFile = onMainMetaPath(dir, id);
    if (!existsSync(metaFile)) {
      mkdirSync(join(metaFile, ".."), { recursive: true });
      writeFileSync(metaFile, `${JSON.stringify({ base: headSha(dir) }, null, 2)}\n`);
    }
  }
  return dir;
}

const LOCAL_STATUS = { done: "done", in_review: "review", blocked: "blocked" };

/**
 * Commit range base. Parent tickets with pipeline state use the recorded planning base
 * so landing before closing does not yield an empty `main..HEAD` range.
 * Tickets started with `--on-main` use the recorded start HEAD on `main`.
 */
function commitBase(dir, id) {
  if (hasState(dir, id)) return loadState(dir, id).base;
  return readOnMainBase(dir, id) ?? MAIN_BRANCH;
}

function evidenceAttachments(dir, evidence, attachments) {
  const evidenceDir = dirname(evidence);
  const paths = new Set();
  for (const attachment of attachments) {
    const file = resolve(dir, attachment);
    const location = relative(evidenceDir, file);
    if (
      isAbsolute(attachment) ||
      isAbsolute(location) ||
      !location ||
      location === ".." ||
      location.startsWith(`..${sep}`) ||
      !lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
      realpathSync(file) !== file
    ) {
      throw new Blocked(
        `Attachment must be a checkout-relative regular file in this ticket evidence directory: ${attachment}.`,
      );
    }
    paths.add(relative(dir, file));
  }
  return [...paths].sort((a, b) => a.localeCompare(b, "en"));
}

/**
 * Closes a ticket: verifies working tree, commits, check record, and evidence → updates checkboxes →
 * posts evidence comment → advances status → updates pipeline state → runs closing audit.
 * @returns {{text: string, exitCode: number}}
 */
export function close(
  id,
  {
    cwd,
    tracker,
    inReview = false,
    deferCheck = false,
    blocked = /** @type {string | null} */ (null),
    processes = processTable,
    fastCheck = runFastCheck,
    ciCheck = greenCi,
    attachments = [],
  },
) {
  const dir = toplevel(cwd);
  const branch = currentBranch(dir);
  if (branch === MAIN_BRANCH && !readOnMainBase(dir, id)) {
    throw new Blocked(`Run close on the ticket branch, not on ${MAIN_BRANCH}`);
  }

  // A staged review can defer the integration gate. Completion still requires fresh proof.
  if (deferCheck && (!inReview || blocked)) {
    throw new Blocked("--defer-check requires --in-review");
  }
  const proof = checkProof(dir);
  const deferred = deferCheck && !proof.ok;
  const quickGate = !proof.ok && !blocked && !deferred;
  if ((quickGate || deferred) && dirtyPaths(dir).length > 0) throw new Blocked(proof.reason);

  const issue = tracker.get(id);
  const parent = parentOf(tracker, issue);
  const siblings = parent ? childrenOf(tracker, parent).map((child) => child.identifier) : [];
  const ownChildren = childrenOf(tracker, id).map((child) => child.identifier);
  const base = commitBase(dir, id);
  const commits = ticketCommits(dir, [id, ...ownChildren], base);
  if (commits.length === 0 && !blocked) {
    throw new Blocked(
      `No commit in ${base === MAIN_BRANCH ? MAIN_BRANCH : base.slice(0, 8)}..HEAD mentions ${id}; commit using the commit skill with (${id}) in the subject`,
    );
  }

  const file = evidencePath(dir, id);
  if (!existsSync(file)) throw new Blocked(`Evidence file missing: ${file}; run start first`);
  const content = readFileSync(file, "utf8");
  const { problems, verdicts } = checkEvidence(content, {
    id,
    criteria: criteriaOf(issue.description),
    siblings,
    blocked: Boolean(blocked),
  });
  if (problems.length > 0) {
    throw new Blocked(
      `Evidence ${file} needs fixes:\n${problems.map((line) => `- ${line}`).join("\n")}`,
    );
  }

  const open = unverified(verdicts);
  let status = "done";
  if (blocked) status = "blocked";
  else if (inReview) status = "in_review";
  else if (open.length > 0) {
    throw new Blocked(
      `Unverified acceptance criteria remain:\n${open.map((line) => `- ${line}`).join("\n")}\n` +
        "Pass --in-review for manual verification or --blocked <reason> if blocked externally.",
    );
  }

  // Reuse the pnpm check record of a matching tree, then CI for this exact commit; dry-run does not execute checks.
  const quickProof = quickGate ? quickCheckProof(dir) : { ok: false, reason: "" };
  const ci = quickGate && !quickProof.ok ? ciCheck(dir, headSha(dir)) : null;
  if (quickGate && !quickProof.ok && !ci && !tracker.dryRun) {
    const before = headSha(dir);
    if (!fastCheck(dir)) throw new Blocked(`pnpm check failed; cannot close ${id} as ${status}`);
    if (headSha(dir) !== before || dirtyPaths(dir).length > 0) {
      throw new Blocked("Working tree changed during pnpm check; commit changes and re-run close");
    }
  }

  let comment = renderEvidence(content, {
    id,
    branch,
    commits,
    check: proof.ok ? proof.record : null,
    quickCheck: quickGate,
    deferred,
    ci,
  });
  if (blocked)
    comment = comment.replace(headingOf(id), `${headingOf(id)}\n\n- Blocked: ${blocked}`);
  const files = evidenceAttachments(dir, file, attachments);
  let attachmentMarker;
  if (files.length > 0) {
    const fingerprint = createHash("sha256").update(comment.trim());
    for (const file of files) {
      const digest = createHash("sha256")
        .update(readFileSync(join(dir, file)))
        .digest("hex");
      fingerprint.update(JSON.stringify([file, digest]));
    }
    // Multica can rewrite attachment links on upload, so compare the stable marker on retry.
    attachmentMarker = `<!-- sigo-ticket-evidence-attachments:${fingerprint.digest("hex")} -->`;
    comment = `${comment.trimEnd()}\n\n${attachmentMarker}\n`;
  }

  const current = issue.description ?? "";
  const description = applyVerdicts(current, verdicts);
  if (description !== current) tracker.setDescription(id, description);
  const posted = tracker
    .comments(id)
    .some((existing) =>
      attachmentMarker
        ? existing.content.includes(attachmentMarker)
        : existing.content.trim() === comment.trim(),
    );
  if (!posted) {
    if (files.length > 0) tracker.addComment(id, comment, { attachments: files, cwd: dir });
    else tracker.addComment(id, comment);
  }

  if (issue.status !== status) tracker.setStatus(id, status);

  const lines = [
    `${id} → ${status}${commits[0] ? ` (${commits[0].sha})` : ""}`,
    ...(deferred
      ? ["pnpm check deferred for integration review. Completion still requires verification."]
      : []),
    ...(quickGate && quickProof.ok
      ? [`Reusing pnpm check record (tree ${quickProof.record.tree.slice(0, 10)})`]
      : []),
    ...(ci ? [`Using green CI for this commit: ${ci.url}`] : []),
    ...(quickGate && !quickProof.ok && !ci && tracker.dryRun
      ? ["No cached pnpm check record (close will run pnpm check without --dry-run)"]
      : []),
    ...formatPlaywrightSummary(proof.ok ? proof.record.playwright : undefined),
  ];
  if (parent && hasState(dir, parent)) {
    const state = loadState(dir, parent);
    const ticket = state.tickets.find((item) => item.id === id);
    if (ticket && !tracker.dryRun) {
      ticket.status = LOCAL_STATUS[status];
      ticket.commit = headSha(dir, true);
      saveState(dir, parent, state);
      lines.push(`Pipeline ${parent}: marked ${id} as ${ticket.status}`);
    }
  }
  if (tracker.dryRun) {
    return {
      text: `${lines.join("\n")}\n(dry-run: tracker not updated; closing audit skipped)\n`,
      exitCode: 0,
    };
  }

  const receipt = `${lines.join("\n")}\nMultica ticket updates completed.\n\n`;
  try {
    const report = audit(id, { cwd: dir, tracker, processes });
    return {
      text: `${receipt}${report.exitCode === 0 ? "Closing audit passed" : "Closing audit found follow-up items"}\n${report.text}`,
      exitCode: report.exitCode,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      text: `${receipt}Closing audit could not run; please re-run audit.\n${message}\n`,
      exitCode: 1,
    };
  }
}

/** Checks leftover processes only inside isolated worktrees (skipping the developer's primary checkout). */
function leftoversIn(dir, processes) {
  if (dir === mainRoot(dir)) return;
  return leftoversOf(processes(), { dir, self: process.pid });
}

/** Read-only closing audit. Tests may inject a static process table. */
export function audit(id, { cwd, tracker, processes = processTable }) {
  const dir = toplevel(cwd);
  const issue = tracker.get(id);
  const parent = parentOf(tracker, issue);
  const ownChildren = childrenOf(tracker, id).map((child) => child.identifier);
  return formatAudit(
    auditTicket({
      id,
      issue,
      comments: tracker.comments(id),
      commits: ticketCommits(dir, [id, ...ownChildren], commitBase(dir, id)),
      dirty: dirtyPaths(dir),
      siblings: parent ? childrenOf(tracker, parent).map((child) => child.identifier) : [],
      leftovers: leftoversIn(dir, processes),
    }),
  );
}

function branchesOf(root, id) {
  const base = branchFor(id);
  return localBranches(root).filter((branch) => branch === base || branch.startsWith(`${base}-`));
}

/** Used by `start`: reuses a unique `feat/sigo-<n>[-*]` branch, defaults to `feat/sigo-<n>`, stops on ambiguity. */
function ticketBranch(root, id) {
  const matches = branchesOf(root, id);
  if (matches.length > 1) {
    throw new Blocked(
      `Multiple branches match ${id}: ${matches.join(", ")}; clean up extra branches first`,
    );
  }
  return matches[0] ?? branchFor(id);
}

/** Used by `land` / `cleanup`: requires a unique local branch matching the ticket ID. */
export function resolveBranch(root, id, given) {
  if (given) return given;
  const matches = branchesOf(root, id);
  if (matches.length !== 1) {
    const base = branchFor(id);
    throw new Blocked(
      matches.length === 0
        ? `No ${base} or ${base}-* branch found; specify with --branch`
        : `Multiple branches match ${id}: ${matches.join(", ")}; specify with --branch`,
    );
  }
  return matches[0];
}

/** Runs `pnpm check` in the ticket checkout when the tree has no passing check record. */
function runFastCheck(dir) {
  const result = spawnSync("pnpm", ["check"], { cwd: dir, stdio: "inherit", env: process.env });
  return result.status === 0;
}

const ciRunsSchema = z.object({
  check_runs: z.array(
    z.object({
      name: z.string(),
      head_sha: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      html_url: z.string(),
      app: z.object({ slug: z.string() }),
    }),
  ),
});

/**
 * Finds a passing `ci-ok` job for exactly `sha` in a GitHub check-runs payload. Every reported
 * `ci-ok` must have passed, so a failed or running rerun is not proof.
 * @returns {{url: string} | null}
 */
export function parseGreenCi(payload, sha) {
  const parsed = ciRunsSchema.safeParse(payload);
  if (!parsed.success) return null;
  const runs = parsed.data.check_runs.filter(
    (run) => run.name === "ci-ok" && run.app.slug === "github-actions" && run.head_sha === sha,
  );
  const passed = runs.every((run) => run.status === "completed" && run.conclusion === "success");
  return runs.length > 0 && passed ? { url: runs[0].html_url } : null;
}

/** Asks GitHub for a green `ci-ok` on this commit; any lookup failure means no proof. */
function greenCi(dir, sha) {
  const result = spawnSync(
    "gh",
    ["api", `repos/{owner}/{repo}/commits/${sha}/check-runs?check_name=ci-ok`],
    { cwd: dir, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] },
  );
  if (result.error || result.status !== 0) return null;
  try {
    return parseGreenCi(JSON.parse(result.stdout), sha);
  } catch {
    return null;
  }
}

/** Fast-forward merges the ticket branch into `main` from the primary checkout. */
export function land(id, { cwd, branch: given, fastCheck: check = runFastCheck }) {
  const root = mainRoot(cwd);
  const branch = resolveBranch(root, id, given);
  if (currentBranch(root) !== MAIN_BRANCH) {
    throw new Blocked(`Primary checkout is not on ${MAIN_BRANCH} (${currentBranch(root)})`);
  }
  const dirty = dirtyPaths(root);
  if (dirty.length > 0) throw new Blocked(`Primary checkout is dirty: ${listPaths(dirty)}`);
  if (!checkProof(root, branch).ok && !quickCheckProof(root, branch).ok) {
    const dir = worktreeOf(root, branch) ?? root;
    if (!check(dir)) {
      throw new Blocked(`pnpm check failed for ${branch}; fix checks on the ticket branch first`);
    }
  }
  if (!isAncestor(root, MAIN_BRANCH, branch)) {
    throw new Blocked(
      `${branch} cannot fast-forward onto ${MAIN_BRANCH}; rebase onto ${MAIN_BRANCH} and re-run pnpm check`,
    );
  }
  git(root, ["merge", "--ff-only", branch]);
  return `${branch} fast-forward merged into ${MAIN_BRANCH} (${headSha(root, true)})`;
}

/** Archives evidence into the primary checkout and removes worktree, branch, and pipeline state after landing. */
export function cleanup(
  id,
  { cwd, branch: given, now = () => new Date(), removeWorktree = defaultRemoveWorktree },
) {
  const root = mainRoot(cwd);
  const branch = resolveBranch(root, id, given);
  if (currentBranch(root) !== MAIN_BRANCH) {
    throw new Blocked(
      `Primary checkout is not on ${MAIN_BRANCH} (${currentBranch(root)}); switch back before cleanup`,
    );
  }
  if (!isAncestor(root, branch, MAIN_BRANCH)) {
    throw new Blocked(`${branch} is not merged into ${MAIN_BRANCH} yet; run land first`);
  }
  const lines = [];
  const dir = worktreeOf(root, branch);
  if (dir === root) {
    throw new Blocked(
      `${branch} is checked out in the primary checkout; switch back to ${MAIN_BRANCH}`,
    );
  }
  if (dir) {
    const from = join(dir, ".scratch", "ticket");
    if (existsSync(from)) {
      const to = join(
        root,
        ".scratch",
        "ticket-archive",
        `${branch.replaceAll("/", "-")}-${now().toISOString().replaceAll(":", "")}`,
      );
      mkdirSync(join(to, ".."), { recursive: true });
      renameSync(from, to);
      lines.push(`Archived evidence to ${to}`);
    }
    removeWorktree(root, dir);
    lines.push(`Removed worktree ${dir}`);
  }
  git(root, ["branch", "-d", branch]);
  lines.push(`Removed branch ${branch}`);
  if (hasState(root, id)) {
    removeState(root, id);
    lines.push(`Removed pipeline state for ${id}`);
  }
  return lines.join("\n");
}
