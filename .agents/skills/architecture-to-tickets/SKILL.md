---
name: architecture-to-tickets
description: Maintainer-only skill. Verify, prioritize, and file batches of architecture, code-review, or bug-diagnosis findings into staged Multica SIGO parent and child tickets. External open-source contributors use GitHub Issues / PRs instead.
disable-model-invocation: true
---

> **Maintainer-only**: This skill writes to Sigo's internal Multica tracker (`SIGO-<n>`). External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../../CONTRIBUTING.md)) and should ignore this workflow.

You are the **orchestrator**: verify candidate findings against the codebase, prioritize them, file Multica tickets, self-check them, and hand over execution groups. Do not implement code or push branches.

## Input & Routing

This skill processes **batches of un-grilled candidates** from three sources:

- Architecture review reports where the maintainer wants to file tickets directly without grilling each item individually
- `code-review` findings
- `diagnosing-bugs` conclusions

Copy any source report under `.scratch/architecture-to-tickets/<timestamp>/`. Ideas already finalized through interactive grilling follow `/to-spec` → `/to-tickets` instead.

Authoritative sources:

- Code at current `HEAD`; domain constraints in [GLOSSARY.md](../../../GLOSSARY.md), [docs/domain-model.md](../../../docs/domain-model.md), and [docs/adr/](../../../docs/adr/).
- Ticket formatting in [issue-tracker.md](../../../docs/agents/issue-tracker.md); project, status keys, label UUIDs, and CLI rules in [multica.md](../../../docs/agents/multica.md).

## 1. Verify Against Code

Check every factual claim against current `HEAD`—never copy report claims blindly:

```sh
git grep -n '<symbol-or-copy>'
git log --oneline -S'<symbol>' -- <path>
git ls-files <path>
```

- Correct wrong file paths, line numbers, and counts before writing tickets.
- For any claimed bug, verify a reachable path (who writes, who triggers, how a user hits it); downgrade unverified claims to "potential".
- Run existing tests or minimal repro commands where cheap; run `pnpm check` if baseline proof is needed.

Done when every candidate has `claim / evidence pointer / verdict`.

## 2. Prioritize (Single Human Gate)

Group verified candidates into three tiers: **Fix First**, **Worth Investing**, and **Defer / Skip**, with a one-line rationale and evidence pointer each.

Present the table to the maintainer and wait for explicit confirmation before filing tickets.

## 3. File Tickets

Write ticket bodies under `.scratch/architecture-to-tickets/<timestamp>/` using self-contained English Markdown linking only to committed repository paths. Include six sections per ticket:

- **Background**: problem, evidence (`file:line` or commit), and affected files.
- **Direction**: chosen approach plus rationale (`option → choice → rationale` when trade-offs exist).
- **Interfaces & Touchpoints**: exact files, exports, seams, and callers (declaring cross-context boundaries per [domain-model.md](../../../docs/domain-model.md)).
- **Acceptance Criteria**: mechanically verifiable `- [ ]` items with commands and expected results.
- **Blocked by**: `None` or `Blocked by: SIGO-<n>`.
- **Out of Scope**: adjacent findings explicitly excluded.

File one parent ticket (`feat` label) per approved candidate in Fix First / Worth Investing. Split multi-slice work into staged child tickets (`--parent`, `--stage`, starting with `## Parent Ticket SIGO-<n>`). Follow [issue-tracker.md](../../../docs/agents/issue-tracker.md) for CLI syntax and leave tickets unassigned.

## 4. Self-Check & Release

Verify each ticket:

```sh
node tooling/ticket/cli.mjs show <ID>
git ls-files <referenced-paths>
git status --short
```

Apply `ready-for-agent` only when all four hold:

- At least one verifiable `- [ ]` acceptance criterion.
- Every referenced file is committed on the current branch.
- Design choices and rationales are settled in the ticket body.
- Dependencies are satisfied or listed under `## Blocked by`.

Leave tickets failing any condition for `triage-batch` and note what is missing.

## 5. Deliver

Hand back:

- **Execution grouping table**: parallel lines grouped by stage and non-overlapping file scope, noting `ticket-pipeline SIGO-<n>` entrypoints.
- **Decisions recorded**: especially any choice conflicting with an existing ADR or warranting a new ADR.
- **Deferred items check**: confirm whether any skipped item deserves a separate backlog issue.
- **Unverified scope**: any external write actions not executed.

While developing or debugging this skill, obey the read-only guardrail in [multica.md](../../../docs/agents/multica.md).
