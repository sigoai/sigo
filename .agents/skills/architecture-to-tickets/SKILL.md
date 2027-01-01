---
name: architecture-to-tickets
description: Maintainer-only skill. Verify, prioritize, and file batches of architecture, code-review, or bug-diagnosis findings as SIGO Tasks with ordered Sub-tasks.
disable-model-invocation: true
---

> **Maintainer-only**: needs the `SIGO` Workspace. External contributors use GitHub Issues and pull requests ([CONTRIBUTING.md](../../../CONTRIBUTING.md)).

You are the **orchestrator**: verify candidate findings against the codebase, prioritize them, file Tasks, self-check them, and hand over execution groups. Do not implement code or push branches.

## Input & Routing

This skill processes **batches of un-grilled candidates** from three sources:

- Architecture review reports where the maintainer wants to file Tasks directly without grilling each item individually
- `code-review` findings
- `diagnosing-bugs` conclusions

Copy any source report under `.scratch/architecture-to-tickets/<timestamp>/`. Ideas already finalized through interactive grilling follow `/to-spec` → `/to-tickets` instead.

Authoritative sources:

- Code at current `HEAD`; domain constraints in [GLOSSARY.md](../../../GLOSSARY.md), [docs/domain-model.md](../../../docs/domain-model.md), and [docs/adr/](../../../docs/adr/).
- Statuses, the Acceptance checklist and the commands in [issue-tracker.md](../../../docs/agents/issue-tracker.md).

## 1. Verify Against Code

Check every factual claim against current `HEAD`—never copy report claims blindly:

```sh
git grep -n '<symbol-or-copy>'
git log --oneline -S'<symbol>' -- <path>
git ls-files <path>
```

- Correct wrong file paths, line numbers, and counts before writing Tasks.
- For any claimed bug, verify a reachable path (who writes, who triggers, how a user hits it); downgrade unverified claims to "potential".
- Run existing tests or minimal repro commands where cheap; run `pnpm check` if baseline proof is needed.

Done when every candidate has `claim / evidence pointer / verdict`.

## 2. Prioritize (Single Human Gate)

Group verified candidates into three tiers: **Fix First**, **Worth Investing**, and **Defer / Skip**, with a one-line rationale and evidence pointer each.

Present the table to the maintainer and wait for explicit confirmation before filing Tasks.

## 3. File Tasks

Write the descriptions under `.scratch/architecture-to-tickets/<timestamp>/` as self-contained English Markdown that links only to committed repository paths. Each has five sections:

- **Background**: problem, evidence (`file:line` or commit), and affected files.
- **Direction**: chosen approach plus rationale (`option -> choice -> rationale` when trade-offs exist).
- **Interfaces & Touchpoints**: exact files, exports, seams, and callers (declaring cross-context boundaries per [domain-model.md](../../../docs/domain-model.md)).
- **Acceptance Criteria**: `- [ ]` items that a command proves, with the expected result.
- **Out of Scope**: adjacent findings explicitly excluded.

File one Task with the labels `feat` and `needs-triage` per approved candidate in Fix First or Worth Investing. Work of several slices becomes a parent with Sub-tasks in one `sigo task create --from` file, where `blockedBy` holds the order. Assign all of them to the person who asked (`"assignee": "me"`). Create them with `"status": "Backlog"` in the file, or `--status Backlog`, because a new Task is in `Todo` otherwise and an agent can take it.

## 4. Self-Check & Release

Read each one back with `sigo task view`, and check `git ls-files <referenced-paths>`. Move it to `Todo`, with `ready-for-agent` in place of `needs-triage`, only when all four hold:

- At least one Acceptance criterion that can be verified.
- Every referenced file is committed on the current branch.
- Design choices and their reasons are settled in the description.
- Every dependency is a relation.

Move a parent once all its Sub-tasks are there. A Task that fails one of them stays in `Backlog`, with a comment that says what is missing for `triage-batch`.

## 5. Deliver

Hand back:

- **Order**: `sigo task next SIGO-<n>` of each parent, with the Sub-tasks that can run at once because their files are disjoint, and `ticket-pipeline SIGO-<n>` as the way to start.
- **Decisions recorded**: especially any choice that conflicts with an ADR or needs a new one.
- **Deferred items**: whether a skipped one deserves a Task in `Backlog`.
- **Unverified scope**: any external write that was not made.

Try changes to this skill on an isolated Workspace, never on `SIGO`.
