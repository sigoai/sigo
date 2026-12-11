---
status: superseded by ADR-0056
---

# Space Is the Shared Container, Project Is the Local Workbench

> [ADR-0036](./0036-personal-workspace-entitlement-and-service-split.md) adds the single-Owner rule and the paid entitlement for operating a Space.

Date: 2026-12-06. Decided by the owner. This ADR changes names, not structure. It amends [ADR-0033](./0033-personal-accounts-and-boards.md) and [ADR-0034](./0034-board-docs-and-designs.md).

ADR-0034 made the Board hold Tasks, Pages, and Designs. A name that suggests a task board no longer fits that scope. Meanwhile `Space` already names something else in the product: the sidebar unit of tabs on one core, grouped by computer. Two meanings of one word cannot coexist, and the shared container deserves the more general name.

## Decision

### The shared container is a Space

- **Board is renamed Space.** A Space is the only shared container in Sigo. It holds Tasks, Pages, and Designs under one member list, one set of roles (`Owner`, `Member`), and one invitation flow. Every rule of ADR-0033 and ADR-0034 applies with "Board" read as "Space".
- The **Board key** becomes the **Space key**. Task numbers stay `PAY-41`. `Board member`, `Board role`, `Board Owner`, and `Board-scoped labels` become `Space member`, `Space role`, `Space Owner`, and `Space-scoped labels`.
- A Space is still not a Workspace. There is no organization layer: sign-up creates only a personal account, Bots, Connections, plan, and usage stay with the account, and a Space has no integrations and is never billed per seat. A Space is the shared place, not an owner of Bots or billing.
- There is still exactly one shared layer. A Space does not contain other Spaces.
- The Task list can offer a `List` and a `Kanban` layout. `Board` stops being a product noun.
- A Space page has three tabs: `Tasks`, `Pages`, and `Designs`, in that order, with `Tasks` as the default. `Issues`, `Docs`, and `Wiki` are not used. Full UI screens are called screens or views, so `Page` always means a Page of content.

### The local workbench is a Project

- **Today's Space is renamed Project.** A Project is a unit of tabs on a single core, private to its environment, with an initial directory, usually a Git checkout. Sidebar Projects are grouped by computer, and linked-worktree Projects nest under their repository's primary checkout Project when present.
- A Project belongs to one computer and is never shared. It is not a Linear-style Project. A Space has no Task grouping layer, and a future grouping inside a Space must not be called a Project.
- `Space repository` becomes `Project repository`. Where Inbox text says ordinary terminals live in `Spaces`, it now says `Projects`.
- The same repository on two computers is two Projects. Nothing merges them.
- A Space is not bound to a repository or a Project. When a Bot works a Task, it picks a Project on its own computer, as ADR-0033 already implies.

### How the rename lands

- The rename happens in one pass, in this order: first every current `Space` meaning becomes `Project`, then every `Board` meaning becomes `Space`. No intermediate state uses `Space` for both.
- ADR-0033 and ADR-0034 keep their text. Each gets a banner at the top that says `Board` reads `Space` and the terminal `Space` reads `Project`, so history stays honest and the diff stays small. [GLOSSARY.md](../../GLOSSARY.md), the design decisions, the design boards, UI strings, and code identifiers are updated.
- The entry point for Spaces (today a Labs footer entry, [Design Decision 0069](../design/decisions/0069-workspaces-entry-in-sidebar-footer.md)) is not decided here. It needs its own decision now that a Space carries Pages and Designs.

## Considered Options

- **Keep `Board` for the shared container.** Rejected: it describes one view of Tasks, not a place that holds Pages and Designs.
- **Rename the shared container `Workspace`.** Rejected: it carries organization ownership of Bots and billing, which ADR-0033 removed on purpose.
- **Keep `Space` for terminals and name the shared container something else (`Team`, `Hub`).** Rejected: `Team` implies an organization, and `Space` is the best word for the shared place, so the local concept is the one to move.
- **Call the local unit `Repo`.** Rejected: a Project can be a plain directory, and worktree rows are not repositories.
- **Put Spaces inside Spaces or Boards inside Spaces.** Rejected for the reason in ADR-0033: two shared layers to explain and permission.

## Consequences

- GLOSSARY.md replaces the current `Space` terminal entries (`Space`, `Space repository`, and mentions in `Inbox`) with `Project`, and replaces the Board entries with Space. The `Avoid` lists change: `Workspace`, `team`, and `organization` stay forbidden, and `space` is no longer forbidden for the shared container.
- Design boards that show Board UI (`DeskWorkspaceLabels`, `DeskWorkspaceMembers`, `DeskWorkspaceStatuses`, `DeskTaskList`, `DeskNewTask`, `DeskTaskDetail`) and `DeskShell` need renamed copy. `docs/design/manifest.json` and the exported specs follow.
- Code, wire shapes, and persisted keys that say `space` for the terminal unit or `board` for the shared container need renaming. Check [docs/agents/storage-dictionary.md](../agents/storage-dictionary.md) before touching persisted keys, and add a migration wherever a persisted name changes.
- Pages that reuse the ordinary word "board" (such as design boards in `.dc.html` files) are unaffected and keep their current names.
