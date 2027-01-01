import {
  agent,
  bot,
  buildExtendedDeskPaletteFixtureScene,
  icon,
  open,
  openOrAct,
  plain,
  row,
  SHELL,
  SPACE,
} from "./palette-fixture-label-views.ts";
import { SPACE_ACTIONS } from "./palette-fixture-row-actions.ts";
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

const RESULTS_ROWS: readonly PaletteResultRowVm[] = [
  row("space:sp-sigo", "space", SPACE, { pre: "", hit: "sig", post: "o" }, "MacBook Pro · main", {
    kindLabel: "Space",
    targetId: "sp-sigo",
  }),
  row(
    "terminal:t7",
    "terminal",
    agent("claude"),
    { pre: "claude — ", hit: "SIG", post: "O-13 wrap-up" },
    "Waiting for reply · sigo",
    { kindLabel: "Terminal", statusDot: "attention", targetId: "t7" },
  ),
  row(
    "bot-conversation:iris",
    "bot-conversation",
    bot(3, 1),
    { pre: "The ", hit: "sig", post: "nal handler is fixed" },
    "Iris",
    { kindLabel: "Conversation", targetId: "iris", targetRoute: "/?bot=iris&env=local" },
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
    SPACE,
    { pre: "", hit: "sig", post: "o-mobile" },
    "Mac mini · Offline",
    {
      kindLabel: "Space",
      targetId: "sp-mobile",
    },
  ),
  row(
    "project:pr-signal",
    "project",
    icon("target"),
    { pre: "", hit: "Sig", post: "nal routing" },
    "Design Crit",
    {
      kindLabel: "Project",
      targetId: "pr-signal",
      targetRoute: "/?workspaces=ws-1&project=signal-routing-0123456789ab",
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
      SPACE,
      plain("edgex-web"),
      "Mac mini · feat/security-hardening",
      {
        statusDot: "attention",
        targetId: "sp-edgex",
      },
    ),
    row("space:sp-berth", "space", SPACE, plain("berth"), "MacBook Pro · main", {
      kbd: switching ? "⌘P" : null,
      targetId: "sp-berth",
    }),
    row("space:sp-cedar", "space", SPACE, plain("cedar"), "MacBook Pro · develop", {
      statusDot: "active",
      targetId: "sp-cedar",
    }),
    row("space:sp-mobile", "space", SPACE, plain("sigo-mobile"), "Mac mini · Offline", {
      targetId: "sp-mobile",
    }),
    row("space:sp-sigo", "space", SPACE, plain("sigo"), "MacBook Pro · main · Current", {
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
          hints: openOrAct("Open Space"),
          groups: [
            {
              id: "recent",
              label: "Recent",
              rows: [
                row("space:sp-sigo", "space", SPACE, plain("sigo"), "MacBook Pro · main", {
                  kindLabel: "Space",
                }),
                row("bot:reviewer", "bot", bot(4, 2), plain("Reviewer"), "Bot · reviewing PR 412", {
                  kindLabel: "Bot",
                  statusDot: "active",
                }),
                row(
                  "space:sp-edgex",
                  "space",
                  SPACE,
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
                  agent("claude"),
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
                row("space:sp-berth", "space", SPACE, plain("berth"), "MacBook Pro · main", {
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
          hints: openOrAct("Open Space"),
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
          hints: [...open("Choose")],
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
          hints: [...open("Open Space")],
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
          hints: [
            { label: "Next", keys: ["⌘", "P"], action: null },
            { label: "Let go to open", keys: ["⌘"], action: null },
          ],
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
          hints: [
            ...open("Open terminal"),
            { label: "On the right", keys: ["⌘", "↵"], action: null },
          ],
          groups: [
            {
              id: "tab-1",
              label: "Tab 1 · main",
              rows: [
                row(
                  "terminal:t7",
                  "terminal",
                  agent("claude"),
                  plain("claude — SIGO-13 wrap-up"),
                  "Waiting for reply",
                  { statusDot: "attention", kbd: "⌘1" },
                ),
                row("terminal:t8", "terminal", agent("codex"), plain("codex — review"), "Working", {
                  statusDot: "active",
                }),
              ],
            },
            {
              id: "tab-2",
              label: "Tab 2 · web",
              rows: [
                row(
                  "terminal:t9",
                  "terminal",
                  SHELL,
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

/** Palette with one waiting question of an agent, as `query_palette` projects it from Inbox. */
export const QUESTION_PROJECTION: PaletteQueryResultVm = {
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
          lead: { kind: "bot", value: "3", tone: 1 },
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
            kind: "botConversation",
            environmentId: "env-local",
            botId: "iris",
            taskId: "task-ask",
          },
          paneId: null,
          copyId: null,
          environmentId: "env-local",
          coreId: null,
          spaceId: null,
          spaceName: "Iris",
        },
      ],
    },
  ],
  defaultSelectedId: "inbox:bot:iris:task-ask",
  hints: [],
};
