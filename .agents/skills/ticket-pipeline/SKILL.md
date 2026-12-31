---
name: ticket-pipeline
description: Maintainer-only skill. Orchestrate all child tickets under a Multica parent ticket—dispatching each child in a fresh session, auditing and handing off results, running unified review, and closing/landing. External open-source contributors use GitHub Issues / PRs instead.
disable-model-invocation: true
---

> **Maintainer-only**: This skill orchestrates Sigo's internal Multica parent/child pipelines (`SIGO-<n>`). External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../../CONTRIBUTING.md)) and should ignore this workflow.

You are the **orchestrator**: plan ordering, dispatch child sessions, release downstream stages, audit results, hand off deviations/artifacts, coordinate unified review, and close the parent ticket. Do not write feature code directly. Each child ticket runs in a fresh session via `ship-ticket` to prevent context bleed.

Invocation: `ticket-pipeline SIGO-<n>`. Before starting, read [AGENTS.md](../../../AGENTS.md), [README.md](../../../README.md), [docs/agents/multica.md](../../../docs/agents/multica.md), and [docs/agents/acceptance.md](../../../docs/agents/acceptance.md).

Set `T="node tooling/ticket/cli.mjs"` inside the implementation worktree root. The **pipeline state file** (`<git common dir>/ticket-pipeline/<PARENT>.json`, shared across worktrees) is the single source of truth. Run `$T pipeline show <PARENT>` before each step and `$T pipeline set` immediately after state changes.

**Decision log**: append one row to `.scratch/ticket-pipeline/<PARENT>/decisions.tsv` whenever you decide something on the maintainer's behalf (a child's question, an ordering change, a `Won't fix`, a skipped review). Columns: `time`, `ticket`, `decision`, `why`, `evidence` (a SHA, `file:line`, or path), `result`. Correct a wrong call with a new row; keep earlier rows unchanged.

## 0. Implementation Worktree

```sh
$T show <PARENT>
bash .agents/skills/worktree/worktree-manager.sh list
bash .agents/skills/worktree/worktree-manager.sh create feat/sigo-<n>-pipeline main   # or reuse existing
cd <absolute-path-from-last-line-of-stdout>
pnpm install --frozen-lockfile
```

Warm up known fresh-worktree prerequisites per [references/failure-modes.md](references/failure-modes.md). Run orchestrator commands and launch child sessions from this worktree.

## 1. Plan

```sh
$T pipeline plan <PARENT>
```

Reads child tickets from Multica, orders by stage and ticket number, computes verdicts (`ready`/`waiting`/`triage`/`blocked`/`review`/`done`), and records the base SHA on first run. For external blockers outside the parent, verify their status with `$T show` and clear them via `$T pipeline plan <PARENT> --resolved SIGO-<x>`.

Tickets default to the serial `main` line in one worktree. Use `$T pipeline set <PARENT> <ID> line=<name>` to open a parallel line only for same-stage tickets with strictly disjoint file ownership. Keep tickets touching root `package.json`, `pnpm-lock.yaml`, `tooling/typescript-config`, `.oxlintrc.json`, or the same bounded context serial.

If `plan` warns that the parent ticket has no `- [ ]` acceptance criteria, draft a checklist from its spec/test sections for confirmation in Step 2. For UI tickets, run `$T pipeline preflight <PARENT> <Board>...` and expand state matrices per [design-review](../design-review/SKILL.md). Mark manual-only tickets `status=skip note=<reason>` and re-run `$T pipeline plan <PARENT>`.

## 2. Confirmation Gate (Single Human Gate)

Present the `show` table (order, lines with rationale, expected pause points, hardware/simulator needs, untriaged tickets, and parent checklist draft) and confirm whether the orchestrator is authorized to make routine implementation calls without pausing child sessions. Confirm dispatch with the maintainer for tickets that modify design boards. Record any adjustments with `set` and write the confirmed checklist onto the parent ticket.

## 3. Dispatch Sessions

Use the current orchestrator session's model for all child sessions (see [docs/agents/multi-ticket-orchestration.md](../../../docs/agents/multi-ticket-orchestration.md)).

Choose by runner environment:

- **Desktop session API (`start_session`)**: follow [references/desktop.md](references/desktop.md) to pre-launch sessions for pending tickets and the review-fix pass during the confirmation turn.
- **CLI / terminal (`hc run`)**: follow [references/hc.md](references/hc.md) to launch the first ticket on each line on demand as earlier tickets release.

Record `session=<name>` (and `status=running` for active tickets) via `$T pipeline set`.

## 4. Collect & Release Each Ticket

When a child session stops:

1. **Read report**: commits, quality-gate results, deviations, transitional artifacts, unverified items. Answer routine questions or escalate pause conditions to the maintainer.
2. **Audit**: run `$T audit <ID>`. If any `✗` appears, send the numbered `Follow-up:` block verbatim back to the child session and wait for it to re-run `close`. Record `in_review` items on the manual-verification list.
3. **Per-ticket review**: run [interrogate](../interrogate/SKILL.md) over the ticket's commits (`git log --format=%H --grep='(<ID>)' <base>..HEAD`), skipping docs, copy, or styling-only tickets. When the ticket touches a contract, confirm its evidence records a proven [blast-radius](../blast-radius/SKILL.md) safety fact. Send confirmed findings with their repros back to the child session and re-audit.
4. **Hand off**: route deviations and transitional artifacts from `audit` into downstream ticket comments (`Upstream <ID> (<sha>) carryover: ...` or `transitional artifact removed by this ticket`). Verify removal when the receiving ticket closes.
5. **Release**: confirm `$T pipeline show <PARENT>` reflects `done`/`review` (backfill via `pipeline set` if needed), wake or launch the next ticket on that line, and check `$T pipeline next <PARENT>`.

When `pipeline next` prints `All done`, proceed to Step 5. See [references/failure-modes.md](references/failure-modes.md) for recovery.

## 5. Unified Review

Run partitioned read-only reviewers over `<base>..HEAD` per [references/review.md](references/review.md) and consolidate findings in `.scratch/ticket-pipeline/<PARENT>/review.md` (marking each `Fix` or `Won't fix: <reason>`). Dispatch the review-fix session and confirm its commits carry `(<PARENT>)` with a clean working tree.

## 6. Final Close & Land

```sh
git rebase main            # if main moved; stop and ask on non-trivial conflicts
pnpm check
$T start <PARENT> --here   # generates parent evidence template if missing
```

- Run `$T pipeline changes <PARENT>` to account for any out-of-scope ticket commits.
- Fill `.scratch/ticket/<PARENT>/evidence.md` summarizing child commits, manual verification items, and unified review disposition.
- Run `$T close <PARENT>` (add `--in-review` if manual checks remain).
- Stop and confirm with the maintainer before landing onto `main`. Once approved, run `$T land <PARENT>` and `$T cleanup <PARENT>` from the primary checkout. Do not push unless explicitly asked.

## 7. Final Report

Summarize all child tickets (ticket, commit, status, verification, evidence) plus remaining manual checks, deviations, transitional artifact resolution, decisions made on the maintainer's behalf (from `decisions.tsv`), and unverified scope. Distinguish orchestrator-verified items, audit checks, and child self-reports.

## Pause Conditions & Dev Guardrail

Pause and ask the maintainer on missing labels/criteria, unverified external blockers, irreversible actions, repeated failures after follow-up, or non-trivial rebase conflicts. When modifying `tooling/ticket/` or this skill itself, test only with stub trackers, temporary repos, and `--dry-run`—never mutate live tickets.
