import { icon, plain, row, tile } from "./palette-fixture-label-views.ts";
import type { PaletteActionRowVm, PaletteQueryResultVm } from "./palette-types.ts";

/** What a Space in a Git checkout on this computer offers. */
export const SPACE_ACTIONS: readonly PaletteActionRowVm[] = [
  { id: "space.open", title: "Open", kbd: "↵" },
  { id: "space.new-tab", title: "New terminal here" },
  { id: "space.open-in-finder", title: "Reveal in Finder" },
  { id: "space.rename", title: "Rename" },
  { id: "space.copy-path", title: "Copy path" },
  { id: "space.new-worktree", title: "New worktree…" },
  { id: "space.open-worktree", title: "Open worktree…" },
  { id: "item.favorite", title: "Add to Favorites" },
];

/** One row of each kind that has its own actions, over the Spaces of `PaletteActions.fixture.tsx`. */
export const ROW_ACTIONS_PROJECTION: PaletteQueryResultVm = {
  placeholder: "Search or run a command",
  listLabel: "Results",
  chips: [],
  groups: [
    {
      id: "results",
      label: "Results",
      rows: [
        row("space:sp-mini", "space", tile("M", 1), plain("media"), "Mac mini", {
          targetId: "sp-mini",
          environmentId: "env-mini",
          coreId: "core-mini",
        }),
        row("terminal:t2", "terminal", tile("S", 1), plain("pnpm dev"), "sigo", {
          targetId: "t2",
          paneId: "p2",
          copyId: "vps-tokyo/t2",
        }),
        row("terminal:t9", "terminal", tile("S", 1), plain("codex"), "Not in a pane", {
          targetId: "t9",
          copyId: "t9",
        }),
        row("computer:env-mini", "computer", icon("laptop"), plain("Mac mini"), "Online", {
          targetId: "env-mini",
          environmentId: "env-mini",
        }),
        row("command:new-space", "command", icon("command"), plain("New Space"), "", {
          targetId: "new-space",
        }),
        row("project:pr-1", "project", icon("target"), plain("Signal routing"), "Payments", {
          targetId: "pr-1",
          targetRoute: "/?workspaces=ws-1&project=signal-routing-0123456789ab",
        }),
        row(
          "bot-conversation:iris",
          "bot-conversation",
          tile("I", 4),
          plain("The signal handler is fixed"),
          "Iris",
          { targetId: "iris", targetRoute: "/?bot=iris&env=local" },
        ),
        row("tab:tb-2", "tab", tile("S", 1), plain("web"), "", { targetId: "tb-2" }),
      ],
    },
  ],
  defaultSelectedId: "space:sp-mini",
  hintsLeft: [],
  hintsRight: [],
};
