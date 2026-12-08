---
name: triage-batch
description: Maintainer-only skill. Batch-triage Multica SIGO tickets by verifying ticket premises against current HEAD, classifying into `ready-for-agent`, `blocked`, or `cancelled`, posting rationale comments, and updating statuses/labels without writing code. External open-source contributors use GitHub Issues / PRs instead.
---

> **Maintainer-only**: This skill triages Sigo's internal Multica backlog (`SIGO-<n>`). External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../../CONTRIBUTING.md)) and should ignore this workflow.

You are the **orchestrator**: pull the triage queue, verify each ticket against the codebase, confirm tracker updates, and deliver a summary. Only update tickets and statuses—do not write code.

Authoritative sources: live Multica metadata and current `HEAD`. Follow [multica.md](../../../docs/agents/multica.md) for CLI conventions and [triage-labels.md](../../../docs/agents/triage-labels.md) for label/status mappings (do not invent labels or reassign owners).

## 1. Pull the Queue

Default queue: `backlog`/`todo` tickets lacking `ready-for-agent`, plus `blocked` tickets awaiting review (or an explicit ticket list supplied by the maintainer):

```sh
PROJECT=$(multica project list --output json | jq -r '.[] | select(.title=="Sigo") | .id')
RUN=".scratch/triage-batch/$(date +%Y%m%d-%H%M)"
mkdir -p "$RUN"
for issue_state in backlog todo blocked; do
  multica issue list --project "$PROJECT" --status "$issue_state" --output json \
    --fields identifier,title,status,parent_issue_id,labels,updated_at --limit 100
done | jq -s -r '
  map(.issues) | add | .[]
  | select(.status == "blocked"
      or (([.labels[].name] | index("ready-for-agent")) | not))
  | [.identifier, .status, .title] | @tsv
' | tee "$RUN/queue.txt"
```

Paginate with `--offset` whenever `has_more` is true. Present the queue for confirmation before mutating any tickets.

## 2. Triage Ticket by Ticket

For each ticket in `queue.txt`:

### 2.1 Read Context

```sh
node tooling/ticket/cli.mjs show <ID>
multica issue comment list <ID> --output json --compact
multica issue children <ID> --output json
```

Read parent, child, and `Blocked by` tickets to confirm scope and dependency states.

### 2.2 Verify Premises Against `HEAD`

```sh
git grep -n '<symbol-or-copy>'
git log --oneline -S'<symbol>' -- <path>
git ls-files <path>
```

Check whether the issue still exists, was already resolved, conflicts with an ADR, or has unmet blockers. Anchor every conclusion to `file:line`, a commit SHA, or an ADR section. Run cheap unit repros where helpful; never fake physical devices or external credentials (their absence is itself grounds for `blocked`).

### 2.3 Classify

- **`ready-for-agent`**: verifiable acceptance criteria, no human product decisions or unavailable external hardware/credentials required, and dependencies either satisfied or listed in `## Blocked by`. Tighten minor gaps in the description if unambiguous; otherwise mark `blocked`.
- **`blocked`**: requires human product/design/legal decisions, unavailable hardware/credentials/services, an incomplete upstream blocker, or invalidated premises. State clear unblock conditions (who does what to return it to `todo`).
- **`cancelled`**: already implemented (cite commit SHA / `file:line`), duplicate (use `--duplicate-of <original-id>`), or superseded by an ADR.

### 2.4 Update Description (When Needed)

Write updated English Markdown under `$RUN/<ID>.md` (`## Background`, `## Expected Behavior`, `## Acceptance Criteria`, `## Blocked by`) and update with `--no-start`:

```sh
multica issue update <ID> --description-file "$RUN/<ID>.md" --no-start
```

### 2.5 Post Rationale Comment

Write `$RUN/<ID>-triage.md`:

```md
## Triage

Verdict: ready-for-agent | blocked | cancelled
Evidence:

- <file:line / commit / command output>

Description updates:

- <summary or None>

Human blocker / unblock criteria:

- <required when blocked; otherwise None>

Side notes:

- <out-of-scope observations or None>
```

```sh
multica issue comment add <ID> --content-file "$RUN/<ID>-triage.md"
```

### 2.6 Apply Labels & Status

```sh
READY=$(multica label list --output json | jq -r '.[] | select(.name=="ready-for-agent") | .id')

# ready-for-agent
multica issue label add <ID> "$READY"
multica issue status <ID> todo --no-start

# blocked (remove ready-for-agent first if present)
if multica issue label list <ID> --output json | jq -e '.[] | select(.name=="ready-for-agent")' >/dev/null; then
  multica issue label remove <ID> "$READY"
fi
multica issue status <ID> blocked --no-start

# cancelled / duplicate
multica issue status <ID> cancelled --no-start
multica issue status <ID> cancelled --duplicate-of <original-id>
```

### 2.7 Read-Only Verification

```sh
node tooling/ticket/cli.mjs show <ID> \
  | jq '{identifier,status,labels:[.labels[].name],parent_issue_id}'
multica issue comment list <ID> --output json --compact \
  | jq -r 'sort_by(.created_at) | last | .content' | head -5
```

Append verified rows to `$RUN/results.txt` (`<ID>\t<verdict>\t<one-line reason>`).

## 3. Summarize

Deliver counts per category, execution order/parallel groups for `ready-for-agent`, unblock owners/conditions for `blocked`, resolution links for `cancelled`, side-note recommendations, and any unverified scope.

## Self-Verification Guardrail

While editing or testing this skill, run read-only commands and fixtures only—never mutate live Multica tickets unless explicitly asked to triage a batch.
