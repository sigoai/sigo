---
status: accepted
---

# Workspace Is the Shared Container, Space Is herdr-core's Unit, Page Is Document

Date: 2026-12-11. Decided by the owner. This supersedes [ADR-0035](./0035-space-and-project-terminology.md). Like ADR-0035, it changes names, not ownership.

ADR-0035 took `Space` from the local unit of tabs and gave it to the shared container, renaming the local unit `Project`. That fought `herdr-core`, whose layout calls this unit a Space (`spaces[]`, the `herdr.space` terminal label), and it spent `Project` on something that is not how Linear-style tools use the word. We give each name back to its natural owner and drop all old names without compatibility shims: Sigo has no installed base to protect.

## Decision

- **The shared container is a Workspace.** Every rule ADR-0033 and ADR-0036 set for it stands: a Workspace is not an organization, has exactly one Owner, owns no Bots, connections, plan, or billing, and is never billed per seat. `Space key`, `Space member`, `Space role`, and `Space Owner` become `Workspace key`, `Workspace member`, `Workspace role`, and `Workspace Owner`. Task numbers such as `PAY-41` do not change.
- **Space returns to herdr-core's meaning**: a unit of tabs on one core, private to its environment, grouped by computer in the sidebar. The UI says `Spaces`. Sigo's name matches herdr-core's, not Herdr App's UI, which calls the same unit a workspace; Sigo's Workspace is unrelated to it.
- **Project is reserved** for a future grouping of Tasks inside a Workspace, as in Linear. It is not defined or built now.
- **Page becomes Document**, with `Document revision`, parent Documents, and a `Documents` tab. `Document` means only this content: Sigo's `LayoutDocument` type becomes `LayoutSnapshot`, and a Design Frame is a self-contained HTML file.
- **No history kept.** GLOSSARY, still-valid ADRs, design decisions, design boards, UI strings, code identifiers, API paths (`/v1/workspaces`), D1 tables, and persisted keys move to the new names in place, without banners, aliases, or old routes. D1 data is migrated, not dropped. ADR-0037, the abandoned team Workspace proposal, is deleted so its Workspace cannot be confused with this one. Bot fields such as `terminal_space_id` already mean a herdr-core Space and stay.
- The rename lands in order: `Space` to `Workspace`, then `Project` to `Space`, then `Page` to `Document`, so no state uses one word for two things.

## Considered Options

- **Keep ADR-0035's names.** Rejected: Sigo would keep translating between its `Project` and herdr-core's Space at every layout seam, and `Project` would be unavailable for Task grouping.
- **Avoid `Workspace` because it suggests an organization** (ADR-0035's reason). Accepted as a cost: the familiar word outweighs the risk, and the no-organization rule is stated in the glossary.
- **Keep old names as aliases during migration.** Rejected: there are no existing users, so aliases would only be debt.
