---
name: implement-ticket
description: Maintainer-only skill. Implement a single Multica SIGO ticket in an isolated session (`start`, implement, verify, commit, `pnpm check:full`, write evidence, `close`). Used standalone or as the initial prompt for child sessions launched by `ticket-pipeline`. External open-source contributors use GitHub Issues / PRs instead.
disable-model-invocation: true
---

> **Maintainer-only**: This skill operates on Sigo's internal Multica tracker via `tooling/ticket/cli.mjs`. External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../../CONTRIBUTING.md)) and do not need this workflow.

You are the **implementer** for a single ticket. Invocation format: `/implement-ticket SIGO-<n> [Queue: ...] [Closing: ...]`; explicit prompt constraints override defaults. Implement strictly within the ticket's scope.

Before starting, read [AGENTS.md](../../../AGENTS.md), [docs/domain-model.md](../../../docs/domain-model.md), [docs/agents/acceptance.md](../../../docs/agents/acceptance.md), and [docs/agents/multica.md](../../../docs/agents/multica.md). Load `coding-standards` before editing TypeScript or React.

Set `T="node tooling/ticket/cli.mjs"`. All tracker writes, checkbox updates, evidence comments, status transitions, and pipeline releases go through `$T`—never run manual `multica issue status/update/comment add`. When `$T` exits 1, follow the guidance on stderr and rerun (every step is idempotent).

## 0. Queue (Only When Instructed)

If the prompt specifies queuing, run this before reading or editing any code:

```sh
until $T pipeline ready SIGO-<p> <ID>; do sleep 60; done
```

Run in the background and wait for exit or an explicit release message from the orchestrator.

## 1. Start

```sh
$T start <ID>          # standalone ticket: creates/reuses .worktrees/feat-sigo-<n> and prints path
$T start <ID> --here   # pipeline child ticket: works inside the orchestrator's checkout
multica issue comment list <ID> --output json --compact
```

`start` verifies preconditions (`backlog`/`todo`/`in_progress`, `ready-for-agent` label, `- [ ]` criteria, satisfied blockers), transitions the ticket to `in_progress`, and creates `.scratch/ticket/<ID>/evidence.md`. If blocked, stop without writing code and report back.

For UI or native app comparisons, locate affected boards in the design index and pass `start --board <Board>` (repeatable) to run preflight checks; record verification ownership and constraints in the starting evidence template. Read any upstream handoff comments posted by the orchestrator and handle items assigned to this ticket.

## 2. Implement & Verify

Follow `AGENTS.md`, `GLOSSARY.md`, and `docs/domain-model.md` within the ticket's scope. Start with fast targeted checks (unit tests, single-package `types:check`, `oxlint <files>`).

- **Live verification**: for user-visible or terminal-protocol changes, verify via `verify-web` / `verify-mobile` / `verify-desktop` using an isolated core (temporary `HOME`/XDG and explicit `HC_SOCKET`), and clean up only resources you started. Never interact with the developer's daily `HC_SOCKET`.
- **Single-session implementation**: do not spawn subagents or `hc` child terminals to write code.
- **Device lock**: before using a shared simulator or Electron display, acquire `until mkdir "$(git rev-parse --git-common-dir)/ticket-pipeline/device.lock" 2>/dev/null; do sleep 20; done` and `rmdir` it on completion.
- **Transitional artifacts**: temporary workarounds bridging sibling tickets must name the downstream sibling ticket (`removed by SIGO-x`). If no parent/sibling exists, remove them immediately.

## 3. Commit & Quality Gate

Commit via the `commit` skill (explicit paths only, secret scan passed, Conventional Commit subject ending in `(SIGO-<n>)`). Do not push or merge into `main`.

Use `pnpm check` plus affected Playwright specs while iterating. Before final `done` closing, run `pnpm check:full` on the **final committed tree** (which records tree-hash proof required by `close`). If you edit files after `pnpm check:full`, recommit and rerun it.

## 4. Evidence

Fill `.scratch/ticket/<ID>/evidence.md` (place screenshots/logs under the same directory with relative paths so `cleanup` archives them). `close` fills commits, branch, and quality-gate facts automatically. Validate format before closing with `$T evidence <ID>` (or `--blocked`):

- **Commands & Results**: actual commands run and observed output summaries.
- **Acceptance Criteria**: keep verbatim ticket wording; mark `[x]` verified, `[~]` partial with `(deviation N)` after `→`, or `[ ]` unverified, followed by result and evidence paths.
- **Deviations**: numbered items explaining partial or missed behaviors.
- **Transitional Artifacts**: each item naming `removed by SIGO-x` (or `None`).
- **Unverified**: missing devices, credentials, external services, or unrun real-core checks (or `None`).

## 5. Close

Stop all background shells, Metro, Companion, Electron, and isolated cores started by this session first (leftover processes fail closing audit and stall `hc wait`).

```sh
$T close <ID>                      # fully verified → done
$T close <ID> --in-review          # intermediate release or manual verification remaining
$T close <ID> --blocked "<reason>" # blocked externally (does not require commits or check)
```

`close` checks working tree cleanliness, leftover processes, ticket commits, check proof, evidence syntax, and transitional artifact ownership, then updates checkboxes, posts the evidence comment, advances status, updates pipeline state, and runs a read-only audit. Fix any `✗` items and rerun `close` until exit code is 0.

## 6. Report

Report commit SHA(s), quality-gate results, deviations, transitional artifacts, unverified scope, and remaining manual checks. For standalone tickets, ask for confirmation before landing (`$T land <ID>` then `$T cleanup <ID>` from the primary checkout).

## Pause & Escalate

Stop and ask the orchestrator/maintainer if:

- `start` is blocked (missing label, unmet blocker, or invalidated premise)
- Irreversible actions or real credentials/devices/external services are required
- The same check fails twice in a row
- Design boards or product decisions need to change
