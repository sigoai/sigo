import type { DeskPaletteFixtureScene } from "./palette-fixture-data.ts";
import type {
  PaletteActionRowVm,
  PaletteHintVm,
  PaletteResultRowVm,
  PaletteTextVm,
} from "./palette-types.ts";

export function row(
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
    fullTitle: title.map(({ text }) => text).join(""),
    labels: opts?.labels ?? [],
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
    paneId: opts?.paneId ?? null,
    copyId: opts?.copyId ?? null,
    environmentId: opts?.environmentId ?? "local",
    coreId: opts?.coreId ?? null,
    spaceId: opts?.spaceId ?? null,
    spaceName: opts?.spaceName ?? null,
  };
}

type Lead = PaletteResultRowVm["lead"];
export const SPACE: Lead = { kind: "space", value: "", tone: 0 };
export const SHELL: Lead = { kind: "program", value: "", tone: 0 };
export const agent = (value: string): Lead => ({ kind: "program", value, tone: 0 });
export const bot = (seed: number, tone: number): Lead => ({ kind: "bot", value: `${seed}`, tone });
export const icon = (value: string): Lead => ({ kind: "icon", value, tone: 0 });
const labelDot = (value: string): Lead => ({ kind: "label-dot", value, tone: 0 });
/** What Return does, and the actions of the row. */
export const open = (label: string): readonly PaletteHintVm[] => [
  { label, keys: ["↵"], action: "choose" },
];
export const openOrAct = (label: string): PaletteHintVm[] => [
  ...open(label),
  { label: "Actions", keys: ["⌘", "K"], action: "actions" },
];
export const plain = (text: string): PaletteTextVm => [{ text, hit: false }];
export const marked = (before: string, hit: string, after: string): PaletteTextVm => [
  { text: before, hit: false },
  { text: hit, hit: true },
  { text: after, hit: false },
];
const checkout = [{ name: "Checkout", color: "label-blue", text: marked("", "Checkout", "") }];

export function buildExtendedDeskPaletteFixtureScene(
  view:
    | "pane-name"
    | "pane-commands"
    | "labels-mixed"
    | "labels-similar"
    | "labels-long"
    | "labels-empty",
  spaceActions: readonly PaletteActionRowVm[],
): DeskPaletteFixtureScene {
  switch (view) {
    case "pane-name":
      return {
        view,
        query: "auth",
        activeId: "terminal:t-mr",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: spaceActions,
        projection: {
          placeholder: "",
          listLabel: "Results",
          chips: [],
          defaultSelectedId: "terminal:t-mr",
          hints: openOrAct("Open terminal"),
          groups: [
            {
              id: "results",
              label: "Results",
              rows: [
                row(
                  "terminal:t-mr",
                  "terminal",
                  agent("codex"),
                  plain("codex — Review MR 769"),
                  "Working · shop-web",
                  {
                    kindLabel: "Terminal",
                    statusDot: "active",
                    metaMatch: marked("", "Auth", " refactor"),
                  },
                ),
                row(
                  "terminal:t-tok",
                  "terminal",
                  agent("claude"),
                  plain("claude — Compare token formats"),
                  "Waiting for reply · cedar",
                  {
                    kindLabel: "Terminal",
                    statusDot: "attention",
                    metaMatch: marked("Token ", "auth", " spike"),
                  },
                ),
                row(
                  "task:SIGO-701",
                  "task",
                  icon("check-circle-2"),
                  marked("SIGO-701 Device ", "auth", " expiry"),
                  "Sigo · Todo",
                  { kindLabel: "Task" },
                ),
              ],
            },
          ],
        },
      };

    case "pane-commands":
      return {
        view,
        query: "pane",
        activeId: "command:rename-pane",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: spaceActions,
        projection: {
          placeholder: "",
          listLabel: "Commands",
          chips: [{ key: "commands", label: "Commands", aria: "Remove Commands scope" }],
          defaultSelectedId: "command:rename-pane",
          hints: [...open("Run command")],
          groups: [
            {
              id: "commands",
              label: "Commands",
              rows: [
                row(
                  "command:rename-pane",
                  "command",
                  icon("command"),
                  marked("Rename ", "pane", ""),
                  "SIGO-13 wrap-up",
                ),
                row(
                  "command:copy-id",
                  "command",
                  icon("command"),
                  plain("Copy terminal ID"),
                  "t7",
                  {
                    kbd: "⌘.",
                  },
                ),
                row(
                  "command:zoom-pane",
                  "command",
                  icon("command"),
                  marked("Zoom ", "pane", ""),
                  "",
                  { kbd: "⇧⌘↵" },
                ),
                row(
                  "command:close-pane",
                  "command",
                  icon("command"),
                  marked("Close ", "pane", ""),
                  "",
                  { kbd: "⌘W" },
                ),
                row(
                  "command:focus-pane-left",
                  "command",
                  icon("command"),
                  marked("Focus ", "pane", " left"),
                  "Requires a pane to the left",
                  { disabled: true },
                ),
              ],
            },
          ],
        },
      };

    case "labels-mixed":
      return {
        view,
        query: "checkout",
        activeId: "label:checkout",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: spaceActions,
        projection: {
          placeholder: "",
          listLabel: "Results",
          chips: [],
          defaultSelectedId: "label:checkout",
          hints: [...open("Show Tasks")],
          groups: [
            {
              id: "results",
              label: "Results",
              rows: [
                row(
                  "label:checkout",
                  "label",
                  labelDot("label-blue"),
                  marked("", "Checkout", ""),
                  "Payments",
                  { kindLabel: "Label", openCountLabel: "3 open Tasks" },
                ),
                row(
                  "task:PAY-40",
                  "task",
                  icon("check-circle-2"),
                  marked("PAY-40 Safari ", "checkout", " fixes"),
                  "Payments",
                  { kindLabel: "Task" },
                ),
                row(
                  "task:PAY-46",
                  "task",
                  icon("check-circle-2"),
                  marked("PAY-46 Apple Pay on web ", "checkout", ""),
                  "Payments",
                  { kindLabel: "Task" },
                ),
                row(
                  "task:PAY-37",
                  "task",
                  icon("check-circle-2"),
                  marked("PAY-37 ", "Checkout", " button redesign"),
                  "Payments",
                  { kindLabel: "Task" },
                ),
                row(
                  "task:PAY-39",
                  "task",
                  icon("check-circle-2"),
                  plain("PAY-39 Refund flow for partial captures"),
                  "Payments",
                  { kindLabel: "Task", labels: checkout },
                ),
                row(
                  "task:PAY-34",
                  "task",
                  icon("check-circle-2"),
                  plain("PAY-34 Check the pay window with pop-ups blocked"),
                  "Payments",
                  { kindLabel: "Task", labels: checkout },
                ),
              ],
            },
          ],
        },
      };

    case "labels-similar":
      return {
        view,
        query: "bug",
        activeId: "label:bug",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: spaceActions,
        projection: {
          placeholder: "",
          listLabel: "Results",
          chips: [],
          defaultSelectedId: "label:bug",
          hints: [...open("Show Tasks")],
          groups: [
            {
              id: "results",
              label: "Results",
              rows: [
                row(
                  "label:bug",
                  "label",
                  labelDot("label-red"),
                  marked("", "Bug", ""),
                  "Payments · Type",
                  { kindLabel: "Label", openCountLabel: "4 open Tasks" },
                ),
                row(
                  "label:bugs",
                  "label",
                  labelDot("label-yellow"),
                  marked("", "Bug", "s"),
                  "Payments",
                  { kindLabel: "Label", openCountLabel: "0 open Tasks" },
                ),
              ],
            },
          ],
        },
      };

    case "labels-long":
      return {
        view,
        query: "needs reproduction",
        activeId: "label:needs-repro",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: spaceActions,
        projection: {
          placeholder: "",
          listLabel: "Results",
          chips: [],
          defaultSelectedId: "label:needs-repro",
          hints: [...open("Show Tasks")],
          groups: [
            {
              id: "results",
              label: "Results",
              rows: [
                row(
                  "label:needs-repro",
                  "label",
                  labelDot("label-red"),
                  marked("", "Needs reproduction", " on a physical iPhone or iPad"),
                  "Payments",
                  { kindLabel: "Label", openCountLabel: "1 open Task" },
                ),
              ],
            },
          ],
        },
      };

    case "labels-empty":
      return {
        view,
        query: "Stripe v2",
        activeId: "",
        actionsOpen: false,
        quickSwitchPhase: "idle",
        actions: spaceActions,
        projection: {
          placeholder: "",
          listLabel: "Results",
          chips: [],
          defaultSelectedId: "",
          hints: [],
          groups: [],
        },
      };
  }
}
