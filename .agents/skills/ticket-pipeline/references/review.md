# Unified Review: Partitioned Reviewers

> **Maintainer-only**: Unified review procedure for `ticket-pipeline` Step 5.

Run partitioned read-only reviewers directly against the implementation worktree (rather than a generic review command that might inspect the primary checkout instead).

## Partitioning

Inspect where changes landed:

```sh
git diff --stat <base>..HEAD | awk '{print $1}' \
  | sed -E 's#^((apps|contexts|packages|tooling)/[^/]+).*#\1#' | sort | uniq -c | sort -rn
```

Split into 2–4 non-overlapping partitions, typically:

- **Server & Security**: `contexts/**`, `apps/host-daemon/**`, `apps/desktop/src/**`, `apps/relay/**`, `packages/**`
- **UI**: `apps/web/**`, `apps/mobile/**`
- **Tests & Tooling**: `tooling/**`

Use fewer reviewers if changes only touch one or two areas.

## Dispatch

Launch all read-only reviewers in parallel. Include in every prompt:

- Strictly read-only (no edits or commits; test reviewers may run isolated specs per `docs/agents/acceptance.md` to verify stability).
- Exact **absolute path** to the implementation worktree and scoped diff command `git diff <base>..HEAD -- <partition-paths>`.
- Required reading: `AGENTS.md`, relevant skills (`coding-standards`, `e2e`), parent spec, and relevant ADRs.
- Defect classes to focus on plus any per-ticket deviations or suspicious findings collected during Step 4.
- Output format: English findings verified against `HEAD` with `file:line`, concise defect summary, concrete failure scenario, and suggested fix—drop speculative or pure-style comments.

## Consolidation

Merge reviewer outputs and per-ticket notes into `.scratch/ticket-pipeline/<PARENT>/review.md`, grouped by partition with numbered IDs (`A1`, `B1`, ...) and each item marked `Fix` or `Won't fix: <reason>`.

If fix volume is large, dispatch fix sessions sequentially per partition, recording handoff status in `review.md` after each pass.
