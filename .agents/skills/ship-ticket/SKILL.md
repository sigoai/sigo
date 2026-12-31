---
name: ship-ticket
description: Maintainer-only skill. Single entrypoint to ship a Multica SIGO ticket end-to-end (`harness status --json`, `start`, TDD implementation with `check:affected`, diff-selected verification, standards, spec, and risk-selected correctness review, `commit`, evidence, `close --in-review`). Defaults to `--on-main` on `main`, and also serves as the child-session prompt for `ticket-pipeline`. External open-source contributors use GitHub Issues / PRs instead.
disable-model-invocation: true
---

> **Maintainer-only**: This skill operates on Sigo's internal Multica tracker via `tooling/ticket/cli.mjs`. External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../../CONTRIBUTING.md)) and do not need this workflow.

You are the **implementer** for a single ticket. Invocation format: `/ship-ticket SIGO-<n> [Queue: ...] [Closing: ...]`; explicit prompt constraints override defaults. Implement strictly within the ticket's scope.

Before starting, read [AGENTS.md](../../../AGENTS.md), [docs/domain-model.md](../../../docs/domain-model.md), [docs/agents/acceptance.md](../../../docs/agents/acceptance.md), and [docs/agents/multica.md](../../../docs/agents/multica.md). Load `coding-standards` before editing TypeScript or React.

Set `T="node tooling/ticket/cli.mjs"`. All tracker writes, checkbox updates, evidence comments, status transitions, and pipeline releases go through `$T` -- never run manual `multica issue status/update/comment add`. When `$T` exits 1, follow the guidance on stderr and rerun (every step is idempotent).

## 0. Queue (Only When Instructed)

If the prompt specifies queuing (for example, when launched by `ticket-pipeline`), run this before reading or editing any code:

```sh
until $T pipeline ready SIGO-<p> <ID>; do sleep 60; done
```

Run in the background and wait for exit or an explicit release message from the orchestrator.

## 1. Start

Inspect local verification capabilities first, then choose the start mode from the current branch and maintainer instructions:

```sh
pnpm harness status --json
$T start <ID> --on-main  # default on main: transitions to in_progress and creates evidence without a worktree
$T start <ID>            # isolated worktree: creates/reuses .worktrees/feat-sigo-<n> and prints path
$T start <ID> --here     # existing ticket branch or pipeline child ticket: works in current checkout
multica issue comment list <ID> --output json --compact
```

- Run `pnpm harness status --json` to check local verification capabilities (`gui`, `hc`, `devCore`, `multica`, `playwright`, `canvasSync`, `designRender`, `rust`) and remedies for any unavailable items before writing code. `canvasSync` shows how many board files are pending publish to the canvas and the base version; `designRender` shows whether Chromium and the bundled fonts for `pnpm design:render` are present.
- On `main`, default to `$T start <ID> --on-main` unless the maintainer asks for an isolated worktree (`$T start <ID>`). On any non-`main` branch, `--on-main` exits 1; use `--here` or omit both flags to use a dedicated worktree.
- `start` verifies preconditions (`backlog`/`todo`/`in_progress`, `ready-for-agent` label, `- [ ]` acceptance criteria, satisfied blockers), transitions the ticket to `in_progress`, queries `harness status --json`, and creates `.scratch/ticket/<ID>/evidence.md` with a `Verification Plan` listing available vs unavailable platforms and pre-populated `Unverified` items carrying each unavailable item's `remedy` command. If blocked, stop without writing code and report back.
- For UI or native app comparisons, locate affected boards in the design index and pass `start --board <Board>` (repeatable) to run preflight checks; record verification ownership and constraints in the starting evidence template. Read any upstream handoff comments posted by the orchestrator and handle items assigned to this ticket.

## 2. Implement (TDD)

Follow [AGENTS.md](../../../AGENTS.md), [GLOSSARY.md](../../../GLOSSARY.md), and [docs/domain-model.md](../../../docs/domain-model.md) strictly within the ticket's scope:

- **Test-driven slices**: work in red -> green vertical slices through public seams (CLI entrypoints, HTTP/protocol boundaries, public exports) rather than testing internal helpers.
- **Iterative checks**: run `pnpm check:affected` between slices for fast feedback on affected packages (format, lint, types, unit tests, and affected design checks).
- **Single-session implementation**: do not spawn subagents or `hc` child terminals to write code.
- **Device/display lock**: use `tooling/accept/device-lock.sh` with per-device/display locks per [docs/agents/acceptance.md#code--device-ownership](../../../docs/agents/acceptance.md#code--device-ownership). Unattended flows acquire with `--wait 1800`; on timeout stop and follow the holder/recovery guidance. Close only your own `agent-device` session before releasing your token; never delete a live lock or close another agent's session.
- **Transitional artifacts**: temporary workarounds bridging sibling tickets must name the downstream sibling ticket (`removed by SIGO-x`). If no parent/sibling exists, remove them immediately.

## 3. Verify (Select by Diff)

Select verification scope from the actual diff, acceptance criteria, and the available platforms reported by `pnpm harness status --json`:

- Iterate with `pnpm check:affected` (and targeted Vitest files if narrower feedback is needed) while implementing.
- Use targeted checks during development. Scheduled CI runs the full matrix. `close --in-review` records any pending verification without launching a local gate.
- For UI, protocol, or native changes, run the matching verification skill (`verify`, `verify-web`, `verify-mobile`, `verify-desktop`, `design-review`) and affected Playwright specs for every available platform.
- If a platform required by the diff or acceptance criteria is unavailable in `harness status --json`, mark it explicitly as Unverified in `.scratch/ticket/<ID>/evidence.md` and include the exact `remedy` command from `harness status --json` (and leave any affected acceptance criterion unchecked `[ ]`).
- For live or terminal-protocol verification, use an isolated `herdr-core` (temporary `HOME`/XDG and explicit `HC_SOCKET`) per [docs/agents/acceptance.md](../../../docs/agents/acceptance.md), and clean up only resources started by this session. Never interact with the developer's daily `HC_SOCKET`.

## 4. Review

Before committing, review the complete working diff:

1. **Standards review**: check `coding-standards`, English-only code/comments/docs with ASCII punctuation, `GLOSSARY.md` terminology, cross-package `exports` boundaries, Zod validation at external boundaries, error handling, and design decisions.
2. **Spec review**: check every requirement and acceptance criterion in the ticket against the diff and test assertions to confirm completeness, edge cases, and absence of out-of-scope edits.
3. **Blast radius**: run [blast-radius](../blast-radius/SKILL.md) when the diff touches persisted data, a protocol or sync contract, a trust boundary, a cross-context export, or shared terminal behavior. `UNPROVEN` on a contract change blocks the commit.
4. **Correctness review**: run [interrogate](../interrogate/SKILL.md) when the diff changes runtime behavior. Skip it for docs, copy, or styling-only diffs, and when `ticket-pipeline` launched this session (the orchestrator runs it after `close`). Its adversaries write only repros in their own worktrees, so the single-session rule in Step 2 still holds.

Fix each confirmed finding with its repro as the red test, and rerun affected checks before committing. Record the blast-radius safety fact and the interrogate verdict, or the reason each was skipped, under `Commands & Results` in the evidence.

## 5. Commit

Commit via the [commit](../commit/SKILL.md) skill: explicit file paths only, `scan-staged.sh` secret scan passed, Conventional Commit subject ending in `(SIGO-<n>)`. Never push automatically or pass `--no-verify`.

- A final `close` needs a passing record for the committed tree or a green `ci-ok` on the exact commit. Use `close --in-review` while verification is pending. Neither command starts a local quality gate.

## 6. Evidence & Close

Fill `.scratch/ticket/<ID>/evidence.md` (place screenshots/logs under the same directory with relative paths so `cleanup` archives them). `close` fills commits, branch, and quality-gate facts automatically. Validate format before closing with `$T evidence <ID>` (or `--blocked`):

- **Verification Plan**: pre-filled by `start` from `pnpm harness status --json`, listing available platforms and unavailable platforms (marked unverified with each item's exact `remedy` command). Keep it accurate if environment capabilities change.
- **Commands & Results**: actual commands run (including any targeted tests and affected checks) and observed output summaries.
- **Acceptance Criteria**: keep verbatim ticket wording; mark `[x]` verified, `[~]` partial with `(deviation N)` after the arrow, or `[ ]` unverified, followed by result and evidence paths.
- **Deviations**: numbered items explaining partial or missed behaviors (or `None`).
- **Transitional Artifacts**: each item naming `removed by SIGO-x` (or `None`).
- **Unverified**: unavailable platforms from `harness status --json` with their exact `remedy` command, plus missing devices, credentials, external services, or unrun real-core checks (or `None`).

If the ticket changed design boards (`docs/design/*.dc.html` or `canvas.json`), publish the canvas after the change merges: follow the [design-board](../design-board/SKILL.md) skill's "Publish to the Canvas" steps, run `pnpm design:sync:record <version>`, and record the published canvas version in evidence (or mark it **Unverified (no canvas access)** when `canvasSync` reports `SIGO_DESIGN_CANVAS_URL` unset or the Artifact tool is unavailable).

Stop all background shells, Metro, Host daemon, NSH Desktop, and isolated cores started by this session first (leftover processes fail closing audit and stall `hc wait`).

```sh
$T close <ID> --in-review          # default standalone close -> in_review with evidence
$T close <ID>                      # every acceptance criterion verified -> done
$T close <ID> --blocked "<reason>" # blocked externally (does not require commits or check)
```

`close` checks working tree cleanliness, leftover processes, ticket commits (including `--on-main` commits since the recorded start base), check proof, evidence syntax, and transitional artifact ownership, then updates checkboxes, posts the evidence comment, advances status, updates pipeline state, and runs a read-only audit. Fix any failed items and rerun `close` until exit code is 0.

## 7. Report

Report commit SHA(s), quality-gate and verification results, review outcomes (standards, spec, blast radius, correctness), deviations, transitional artifacts, unverified scope, and remaining manual checks. If the ticket was implemented in a separate worktree branch (not `--on-main`), ask for confirmation before landing (`$T land <ID>` then `$T cleanup <ID>` from the primary checkout).

## Pause & Escalate

Stop and ask the orchestrator/maintainer if:

- `start` is blocked (missing label, unmet blocker, wrong branch for `--on-main`, or invalidated premise)
- Irreversible actions or real credentials/devices/external services are required
- The same check fails twice in a row. First write down the one premise both fixes shared and test it directly. If the evidence disproves it, make one more fix from the corrected premise; otherwise, or if that fix fails, stop and report the premise and evidence
- Design boards or product decisions need to change
