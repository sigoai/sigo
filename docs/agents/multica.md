# Multica Conventions

> **Maintainer-only**: This document describes Sigo's internal maintainer workflow on Multica. External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../CONTRIBUTING.md)) and do not need Multica access or `tooling/ticket/`.

This file is the shared source of truth for Sigo's Multica tracker conventions. Maintainer skills (`architecture-to-tickets`, `triage-batch`, `ticket-pipeline`, `ship-ticket`) share the project, status keys, labels, and CLI rules here.

## Project & Naming

- Project title: `Sigo`. Ticket key prefix: `SIGO` (for example, `SIGO-23`). Workspace slug: `sigo`. Issue tracker: [Multica](https://multica.sigla.pro/sigo/issues) (`multica.sigla.pro/sigo/issues/SIGO-<n>`).
- A maintainer's default local Multica workspace may not be `sigo`. `tooling/ticket/` automatically resolves the `sigo` workspace when `MULTICA_WORKSPACE_ID` is unset. Before running raw `multica` read commands, export it once:

```sh
export MULTICA_WORKSPACE_ID=$(multica workspace list --output json | jq -r '.[] | select(.slug=="sigo") | .id')
```

- Never hardcode workspace, project, or label UUIDs into tickets or scripts. Look up the project ID dynamically:

```sh
PROJECT=$(multica project list --output json \
  | jq -r '.[] | select(.title=="Sigo") | .id')
```

## Status Keys

Verified via `multica issue-status list --output json` (do not invent statuses):

| Status Key    | Name        | Meaning                                                                                  |
| ------------- | ----------- | ---------------------------------------------------------------------------------------- |
| `backlog`     | Backlog     | Unscheduled; assigning here does not start an agent                                      |
| `todo`        | Todo        | Queued/claimable; normal assignment starts an agent, so pipeline writes use `--no-start` |
| `in_progress` | In Progress | Active implementation                                                                    |
| `in_review`   | In Review   | Implementation done, awaiting manual review; satisfies stage barriers                    |
| `blocked`     | Blocked     | Missing decision, credentials, device, or upstream dependency                            |
| `done`        | Done        | All acceptance criteria and evidence complete                                            |
| `cancelled`   | Cancelled   | Duplicate, already implemented, or obsolete                                              |

## Labels

Labels and their paired statuses have one source of truth: [triage-labels.md](./triage-labels.md). Use only the labels listed there; inspect live labels with `multica label list --output json`.

## Child Tickets & Stages

- Create child tickets with `--parent <parent-id>` and `--stage <n>`.
- `stage` is a sequential barrier: child tickets in the same stage may run in parallel; the next stage unlocks only once every ticket in the earlier stage reaches `done`, `cancelled`, or `in_review`.
- `blocked`, `todo`, and `in_progress` do not satisfy a stage barrier.
- Unstaged child tickets sort after staged tickets by ticket number.

## Command Conventions

Read commands:

```sh
node tooling/ticket/cli.mjs show <ID>
multica issue list --project "$PROJECT" --status todo --output json --limit 100
multica issue children <ID> --output json
multica issue comment list <ID> --output json --compact
```

- Prefer `node tooling/ticket/cli.mjs show <ID>` for reading single tickets—it resolves the `sigo` workspace automatically without modifying the user's default workspace (never call `multica workspace switch`).
- `multica issue children <ID> --output json` returns `{stages:[{stage,total,done,issues}], total, unstaged}`.
- `issue list` is paginated; pass `--offset` while `has_more` is true.

Write commands:

```sh
multica issue status <ID> <status-key> --no-start
multica issue update <ID> --description-file "<relative-path>" --no-start
multica issue comment add <ID> --content-file "<relative-path>"
multica issue label add <ID> "$LABEL_ID"
multica issue label remove <ID> "$LABEL_ID"
multica issue status <ID> cancelled --duplicate-of <original-id>
```

- Always pass status **keys** (table above), not display names.
- Always pass `--no-start` on status and description updates to avoid unintended agent dispatch (`issue create` has no `--no-start`; omitting assignee avoids auto-start).
- JSON responses containing ticket descriptions may include unescaped control characters that reject `jq`; parse them leniently with `python3 -c 'import json,sys; d=json.loads(sys.stdin.read(), strict=False); ...'` and reserve `jq` for metadata lists (`project list`, `label list`).
- If `issue create` fails or does not return an ID, query `issue list` by title before retrying to avoid duplicates.
- Label commands require label UUIDs from `multica label list --output json`.
- `--description-file` and `--content-file` only accept paths inside the current working directory; write temp files under `.scratch/` and pass relative paths (never pass `--allow-external-file`).
- Cancel duplicates with `--duplicate-of <original-id>`.

## Development-Time Read-Only Guardrail

When developing or testing ticket skills or `tooling/ticket/`, only read-only tracker commands, local fixtures, unit-test stub trackers, and `tooling/ticket/cli.mjs ... --dry-run` are permitted. Never mutate live Multica tickets while testing tooling; only write to live tickets when a maintainer explicitly executes ticket implementation, triage, or a parent pipeline.

For ticket implementation, always use `node tooling/ticket/cli.mjs start|close|land|cleanup` (which passes `--no-start` and streams bodies over stdin) rather than hand-running raw `multica` write commands.

## Maintainer Skills

Project skills live under `.agents/skills/<name>/SKILL.md` (`.claude/skills` is a symlink to the same directory). The following maintainer-only skills carry `disable-model-invocation: true` (for `architecture-to-tickets`, `ticket-pipeline`, `ship-ticket`, and plugin commands `/to-spec`, `/to-tickets`) and must only be invoked when explicitly requested by a maintainer:

| Maintainer Task                                                                        | Skill                       |
| -------------------------------------------------------------------------------------- | --------------------------- |
| Turn a finalized plan into a parent spec ticket and staged child tickets               | `/to-spec` -> `/to-tickets` |
| Verify and classify architecture, review, or diagnostic findings into staged tickets   | `architecture-to-tickets`   |
| Batch-triage Multica SIGO tickets                                                      | `triage-batch`              |
| Orchestrate a parent ticket across child sessions, handoffs, unified review, and close | `ticket-pipeline`           |
| Ship a single Multica ticket end-to-end (start, implement, review, commit, close)      | `ship-ticket`               |

## Related Maintainer Docs

- [issue-tracker.md](./issue-tracker.md): how planning and triage skills map onto Multica (`SIGO-<n>`), issue language rules, and the Matt Pocock skill flow.
- [triage-labels.md](./triage-labels.md): canonical triage labels and paired Multica status keys.
- [multi-ticket-orchestration.md](./multi-ticket-orchestration.md): child session model inheritance, worktree setup, shared fixtures, and closing rules.
