# Unified Review: Partitioned Reviewers

Run partitioned read-only reviewers directly against the integration worktree (rather than a generic review command that might inspect the primary checkout instead).

## Partitioning

Inspect where changes landed:

```sh
git diff --stat <base>..HEAD | awk '{print $1}' \
  | sed -E 's#^((apps|contexts|packages|tooling)/[^/]+).*#\1#' | sort | uniq -c | sort -rn
```

Split into 2–4 non-overlapping partitions, typically:

- **Server & Security**: `contexts/**`, `crates/**`, `apps/desktop/**`, `apps/relay/**`, `packages/**`
- **UI**: `apps/web/**`, `apps/mobile/**`
- **Tests & Tooling**: `tooling/**`

Use fewer reviewers if changes only touch one or two areas.

## Dispatch

Launch all read-only reviewers in parallel. Include in every prompt:

- Strictly read-only (no edits or commits; test reviewers may run isolated specs per `docs/agents/acceptance.md` to verify stability).
- Exact **absolute path** to the integration worktree and scoped diff command `git diff <base>..HEAD -- <partition-paths>`.
- Required reading: `AGENTS.md`, relevant skills (`coding-standards`, `e2e`), parent spec, and relevant ADRs.
- Defect classes to focus on plus the deviations and doubts from step 4.
- Output format: English findings verified against `HEAD` with `file:line`, concise defect summary, concrete failure scenario, and suggested fix—drop speculative or pure-style comments.

## Consolidation

Merge what the reviewers found and the notes of step 4 into `.scratch/ticket-pipeline/SIGO-<p>/review.md`, grouped by partition with numbered IDs (`A1`, `B1`, ...) and each item marked `Fix` or `Won't fix: <reason>`.

If fix volume is large, dispatch fix sessions sequentially per partition, recording handoff status in `review.md` after each pass.
