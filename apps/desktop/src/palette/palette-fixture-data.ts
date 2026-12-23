import { buildExtendedDeskPaletteFixtureScene } from "./palette-fixture-label-views.ts";
import type { QuickSwitchPhase } from "./palette-model.ts";
import type {
  DeskPaletteViewId,
  PaletteActionRowVm,
  PaletteQueryResultVm,
  PaletteResultRowVm,
} from "./palette-types.ts";

export interface DeskPaletteFixtureScene {
  readonly view: DeskPaletteViewId;
  readonly query: string;
  readonly activeId: string;
  readonly actionsOpen: boolean;
  readonly quickSwitchPhase: QuickSwitchPhase;
  readonly projection: PaletteQueryResultVm;
  readonly actions: readonly PaletteActionRowVm[];
}

function row(
  id: string,
  itemKind: string,
  lead: PaletteResultRowVm["lead"],
  title: PaletteResultRowVm["title"],
  meta: string,
  opts?: Partial<PaletteResultRowVm>,
): PaletteResultRowVm {
  return {
    id,
    itemKind,
    kindLabel: opts?.kindLabel ?? "",
    lead,
    title,
    fullTitle: `${title.pre}${title.hit}${title.post}`,
    metaMatch: opts?.metaMatch ?? null,
    meta,
    openCountLabel: opts?.openCountLabel ?? null,
    statusDot: opts?.statusDot ?? null,
    kbd: opts?.kbd ?? null,
    disabled: opts?.disabled ?? false,
    current: opts?.current ?? false,
    enterable: opts?.enterable ?? itemKind === "space",
    targetId: opts?.targetId ?? id,
    targetRoute: opts?.targetRoute ?? "",
    inboxTarget: opts?.inboxTarget ?? null,
    environmentId: opts?.environmentId ?? "local",
    coreId: null,
    spaceId: opts?.spaceId ?? null,
    spaceName: opts?.spaceName ?? null,
  };
}

const tile = (value: string, tone: number) => ({ kind: "tile", value, tone });
const icon = (value: string) => ({ kind: "icon", value, tone: 0 });
const plain = (pre: string) => ({ pre, hit: "", post: "" });

const SPACE_ACTIONS: readonly PaletteActionRowVm[] = [
  { id: "space.open", title: "Open", kbd: "↵" },
  { id: "space.open-new-window", title: "Open in new window", kbd: "⌘↵" },
  { id: "space.new-tab", title: "New terminal here", kbd: "⌘T" },
  { id: "space.rename", title: "Rename", kbd: "⌘R" },
  { id: "space.copy-path", title: "Copy path", kbd: "⇧⌘C" },
  { id: "space.favorite", title: "Add to Favorites", kbd: "⇧⌘F" },
  { id: "space.close", title: "Close Space", destructive: true },
];

const RESULTS_ROWS: readonly PaletteResultRowVm[] = [
  row(
    "space:sp-sigo",
    "space",
    tile("H", 1),
    { pre: "", hit: "sig", post: "o" },
    "MacBook Pro · main",
    {
      kindLabel: "Space",
      targetId: "sp-sigo",
    },
  ),
  row(
    "terminal:t7",
    "terminal",
    tile("H", 1),
    { pre: "claude — ", hit: "SIG", post: "O-13 wrap-up" },
    "Waiting for reply · sigo",
    { kindLabel: "Terminal", statusDot: "attention", targetId: "t7" },
  ),
  row(
    "task:SIGO-723",
    "task",
    icon("check-circle-2"),
    { pre: "", hit: "SIG", post: "O-723 Project lifecycle" },
    "Sigo · In progress",
    { kindLabel: "Task", targetRoute: "/tasks/SIGO-723" },
  ),
  row(
    "space:sp-mobile",
    "space",
    tile("S", 1),
    { pre: "", hit: "sig", post: "o-mobile" },
    "Mac mini · Offline",
    {
      kindLabel: "Space",
      targetId: "sp-mobile",
    },
  ),
  row("command:sign-out", "command", icon("command"), { pre: "", hit: "Sig", post: "n out" }, "", {
    kindLabel: "Command",
    targetId: "sign-out",
  }),
];

function buildSpacesRows(switching: boolean): readonly PaletteResultRowVm[] {
  return [
    row(
      "space:sp-edgex",
      "space",
      tile("E", 2),
      plain("edgex-web"),
      "Mac mini · feat/security-hardening",
      {
        statusDot: "attention",
        targetId: "sp-edgex",
      },
    ),
    row("space:sp-berth", "space", tile("B", 4), plain("berth"), "MacBook Pro · main", {
      kbd: switching ? "⌘P" : null,
      targetId: "sp-berth",
    }),
    row("space:sp-cedar", "space", tile("C", 3), plain("cedar"), "MacBook Pro · develop", {
      statusDot: "active",
      targetId: "sp-cedar",
    }),
    row("space:sp-mobile", "space", tile("S", 1), plain("sigo-mobile"), "Mac mini · Offline", {
      targetId: "sp-mobile",
    }),
    row("space:sp-sigo", "space", tile("H", 1), plain("sigo"), "MacBook Pro · main · Current", {
      current: true,
      targetId: "sp-sigo",
    }),
  ];
}

export function buildDeskPaletteFixtureScene(view: DeskPaletteViewId): DeskPaletteFixtureScene {
  switch (view) {
    case "empty":
      return {
        view,
        query: "",
        activeId: "space:sp-sigo",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: SPACE_ACTIONS,
        projection: {
          placeholder: "Search or run a command",
          listLabel: "Recent, Needs you, and Favorites",
          chips: [],
          defaultSelectedId: "space:sp-sigo",
          hintsLeft: ["↑↓ Select", "↵ Open", "⌘K Actions"],
          hintsRight: ["esc Close"],
          groups: [
            {
              id: "recent",
              label: "Recent",
              rows: [
                row("space:sp-sigo", "space", tile("H", 1), plain("sigo"), "MacBook Pro · main", {
                  kindLabel: "Space",
                }),
                row(
                  "bot:reviewer",
                  "bot",
                  tile("R", 3),
                  plain("Reviewer"),
                  "Bot · reviewing PR 412",
                  {
                    kindLabel: "Bot",
                    statusDot: "active",
                  },
                ),
                row(
                  "space:sp-edgex",
                  "space",
                  tile("E", 2),
                  plain("edgex-web"),
                  "Mac mini · feat/security-hardening",
                  { kindLabel: "Space" },
                ),
                row(
                  "task:SIGO-723",
                  "task",
                  icon("check-circle-2"),
                  plain("SIGO-723 Project lifecycle"),
                  "Sigo · In progress",
                  { kindLabel: "Task" },
                ),
              ],
            },
            {
              id: "needs-you",
              label: "Needs you",
              rows: [
                row(
                  "terminal:t7",
                  "terminal",
                  tile("H", 1),
                  plain("claude — SIGO-13 wrap-up"),
                  "Waiting for reply · sigo",
                  { kindLabel: "Terminal", statusDot: "attention" },
                ),
              ],
            },
            {
              id: "favorites",
              label: "Favorites",
              rows: [
                row("space:sp-berth", "space", tile("B", 4), plain("berth"), "MacBook Pro · main", {
                  kindLabel: "Space",
                }),
                row("command:add-phone", "command", icon("command"), plain("Add phone"), "", {
                  kindLabel: "Command",
                }),
              ],
            },
          ],
        },
      };

    case "results":
      return {
        view,
        query: "sig",
        activeId: "space:sp-sigo",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: SPACE_ACTIONS,
        projection: {
          placeholder: "",
          listLabel: "Results",
          chips: [],
          defaultSelectedId: "space:sp-sigo",
          hintsLeft: ["↑↓ Select", "↵ Open", "⌘↵ Open in new window", "⌘K Actions"],
          hintsRight: ["esc Clear"],
          groups: [{ id: "results", label: "Results", rows: [...RESULTS_ROWS] }],
        },
      };

    case "actions":
      return {
        view,
        query: "sig",
        activeId: "space:sp-sigo",
        actionsOpen: true,
        quickSwitchPhase: "idle",
        actions: SPACE_ACTIONS,
        projection: {
          placeholder: "",
          listLabel: "Results",
          chips: [],
          defaultSelectedId: "space:sp-sigo",
          hintsLeft: ["↑↓ Select", "↵ Choose"],
          hintsRight: ["esc Back"],
          groups: [{ id: "results", label: "Results", rows: [...RESULTS_ROWS] }],
        },
      };

    case "spaces":
      return {
        view,
        query: "",
        activeId: "space:sp-edgex",
        actionsOpen: false,
        quickSwitchPhase: "held",
        actions: SPACE_ACTIONS,
        projection: {
          placeholder: "Search Spaces",
          listLabel: "Spaces",
          chips: [{ key: "spaces", label: "Spaces", aria: "Remove Spaces scope" }],
          defaultSelectedId: "space:sp-edgex",
          hintsLeft: ["↑↓ Select", "↵ Open"],
          hintsRight: ["⌫ All results"],
          groups: [{ id: "spaces", label: "Spaces", rows: [...buildSpacesRows(false)] }],
        },
      };

    case "spaces-switching":
      return {
        view,
        query: "",
        activeId: "space:sp-berth",
        actionsOpen: false,
        quickSwitchPhase: "switching",
        actions: SPACE_ACTIONS,
        projection: {
          placeholder: "Search Spaces",
          listLabel: "Spaces",
          chips: [{ key: "spaces", label: "Spaces", aria: "Remove Spaces scope" }],
          defaultSelectedId: "space:sp-berth",
          hintsLeft: ["⌘P Next", "Release ⌘ Open"],
          hintsRight: ["esc Cancel"],
          groups: [{ id: "spaces", label: "Spaces", rows: [...buildSpacesRows(true)] }],
        },
      };

    case "inside":
      return {
        view,
        query: "",
        activeId: "terminal:t7",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: SPACE_ACTIONS,
        projection: {
          placeholder: "Search in sigo",
          listLabel: "Tabs and terminals in sigo",
          chips: [{ key: "inside-sigo", label: "sigo", aria: "Leave sigo" }],
          defaultSelectedId: "terminal:t7",
          hintsLeft: ["↑↓ Select", "↵ Open", "⌘↵ Open in right pane"],
          hintsRight: ["esc Back"],
          groups: [
            {
              id: "tab-1",
              label: "Tab 1 · main",
              rows: [
                row(
                  "terminal:t7",
                  "terminal",
                  tile("H", 1),
                  plain("claude — SIGO-13 wrap-up"),
                  "Waiting for reply",
                  { statusDot: "attention", kbd: "⌘1" },
                ),
                row(
                  "terminal:t8",
                  "terminal",
                  tile("H", 1),
                  plain("codex — review"),
                  "In progress",
                  {
                    statusDot: "active",
                  },
                ),
              ],
            },
            {
              id: "tab-2",
              label: "Tab 2 · web",
              rows: [
                row(
                  "terminal:t9",
                  "terminal",
                  tile("H", 1),
                  plain("pnpm dev"),
                  "~/repos/github/sigoai/sigo",
                  { kbd: "⌘2" },
                ),
              ],
            },
          ],
        },
      };

    case "pane-name":
    case "pane-commands":
    case "labels-mixed":
    case "labels-similar":
    case "labels-long":
    case "labels-empty":
      return buildExtendedDeskPaletteFixtureScene(view, SPACE_ACTIONS);
  }
}

/** Palette with one waiting Bot task, as `query_palette` projects it from Inbox. */
export const BOT_TASK_PROJECTION: PaletteQueryResultVm = {
  placeholder: "Search or run a command",
  listLabel: "Needs you",
  chips: [],
  groups: [
    {
      id: "needs-you",
      label: "Needs you",
      rows: [
        {
          id: "inbox:bot:iris:task-ask",
          itemKind: "inbox",
          kindLabel: "Bot",
          lead: { kind: "tile", value: "I", tone: 1 },
          title: { pre: "Guardrail approval", hit: "", post: "" },
          fullTitle: "Guardrail approval",
          metaMatch: null,
          meta: "Waiting for reply · Iris",
          openCountLabel: null,
          statusDot: "attention",
          kbd: null,
          disabled: false,
          current: false,
          enterable: false,
          targetId: "task-ask",
          targetRoute: "",
          inboxTarget: {
            kind: "botTask",
            environmentId: "env-local",
            botId: "iris",
            taskId: "task-ask",
          },
          environmentId: "env-local",
          coreId: null,
          spaceId: null,
          spaceName: "Iris",
        },
      ],
    },
  ],
  defaultSelectedId: "inbox:bot:iris:task-ask",
  hintsLeft: [],
  hintsRight: [],
};
