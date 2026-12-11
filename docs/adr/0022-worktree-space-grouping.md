---
status: accepted
---

# Sidebar Lists Only Real Spaces: Linked-Worktree Spaces Nest Under First Main Checkout and Write Order Back

SIGO-195 requires Sigo's Spaces sidebar to share the same `herdr-app` layout cleanly with Herdr App and rodeo. Previously, the sidebar voted across pane `cwd`s to pick a repository and then rendered every Git worktree found on disk as child rows—even when those worktrees had no Space and could not be opened, and mixing main and linked worktrees in one Space caused repository ownership to jump around.

## Decision

- **Render only real Spaces from the shared layout**: every row corresponds to an entry in `spaces[]` and navigates directly to its own tabs and terminals. On-disk worktrees without a Space are no longer shown as child rows; opening existing worktrees or creating new ones moves to the worktree entrance ([ADR-0023](./0023-worktree-entrance.md), SIGO-199).
- **Group by each Space's actual checkout**: the environment derives the repository (`commonDir`) and checkout (`checkout`) from the Space's first terminal with a readable `cwd` (falling back to `Space.folder`). Repository identity is `(target core, commonDir)` so identical paths on different machines/cores or unrelated repos with the same name never collide. The same placement info (`places`) travels with layout reads so auto-naming and branch badges come from one projection (SIGO-195).
- **Indent linked-worktree Spaces under the first main-checkout Space**: if a repository has at least one Space on its main checkout, all Spaces on linked worktrees of that repository move immediately beneath that **first** main-checkout Space and indent; additional main-checkout Spaces stay top-level, and linked-worktree Spaces without a main-checkout Space stay top-level as well, preserving relative top-level order. This matches Herdr App's `ordered()` in `defaults/mods/spaces/main.js` (upstream `4eec498`) rule-for-rule.
- **Branch and behind counts belong to the Space's own checkout**: each row displays `checkout.branch` (or short SHA on detached `HEAD`) and `checkout.behind` rather than the main worktree's values. Moving a terminal's directory recomputes the projection and re-groups; rows remain clickable when Git data is unavailable. Behind counts use local tracking refs only (no `git fetch`).
- **Write the grouped order back to the shared layout**: the sidebar writes the complete ordered ID list via a `reorder-spaces` intent (with version CAS) only when the document order differs, attempting at most once per version and treating ID-set mismatches as stale without retrying. Because Herdr App's `space.move` produces the exact same target order, both clients converge after one write and stop rewriting. All other Space fields and unknown fields stay untouched, and rodeo keeps working with the same Space IDs.
- **No agent-status aggregation in the sidebar**: old status dots on bare disk worktrees are removed; agents needing attention stay in Inbox, while worktree names and branches remain in pane subtitles.

## Considered options

- **Sort only in the UI without writing back**: Herdr App would immediately rewrite the document to its own order on open, causing permanent client disagreement. Rejected.
- **Keep listing disk worktrees with badges for which have Spaces**: forces users to sift through unopenable rows. Rejected.
- **Bind a Space permanently to a repo or worktree**: drifts out of sync as soon as a terminal runs `cd`. Rejected.
- **Emit per-Space 1-based `move-space` intents**: N CAS writes with wider conflict windows and mismatched index semantics compared to `move-tab`. Replaced by atomic whole-list `reorder-spaces`.

## Consequences

- Opening Sigo converges `spaces[]` order toward the grouped rule; manual drag-reordering of Spaces is not offered in Sigo (and drags in Herdr App re-converge).
- `reorder-spaces` is a new wire intent; older environments return `unsupported_intent` while the sidebar still displays the grouped order locally.
- Repository projections add `commonDir` and `checkout` while preserving `branch`/`head`/`behind` for older consumers.
- Linked-worktree behind counts require one cached read-only `git rev-list` per displayed checkout.
- When a Space's placement is completely unavailable (terminal exited and no `folder`), ordering waits until the next readable cycle. A `folder` pointing to a deleted directory is treated as non-Git without `stat`-ing every Space so one stale Space cannot block sorting forever; deleted worktree paths still group visually under an existing main-checkout Space via `repo/.worktrees/<name>` or `repo.worktrees/<name>` path conventions without fabricating branch data (unless the first terminal has already moved elsewhere).
