import { layoutEditSchema, type LayoutEdit, type LayoutSnapshot } from "../../src/contract.ts";
import {
  type CoreDocuments,
  createTerminal,
  editLayout,
  type TerminalLauncher,
} from "../../src/server.ts";

// Generator for `layout/intents.json`: `herdr-app` documents before and after each layout intent.
// Documents carry fields and node types Sigo does not know; they must survive every edit in place.

export const LAYOUT_VECTORS = "layout/intents.json";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

/** A document as Herdr App might write it, with unknown fields at every level and an unknown node type. */
export const BEFORE = {
  "x-herdr-version": 3,
  spaces: [
    {
      id: "sp1",
      name: "sigo",
      folder: "/home/u/sigo",
      "x-color": "teal",
      tabs: [
        {
          id: "tb1",
          name: "main",
          "x-meta": { pinned: true },
          root: {
            id: "g1",
            type: "row",
            "x-node": 1,
            children: [
              {
                id: "p1",
                type: "block",
                title: "shell",
                size: { weight: 2, "x-min": 10 },
                content: { terminal: "t1", "x-scroll": 5 },
              },
              { id: "p2", type: "block", size: { weight: 1 }, content: { terminal: "t2" } },
              { id: "w1", type: "webview", url: "https://example.com", "x-zoom": 1.25 },
            ],
          },
        },
        {
          id: "tb2",
          root: {
            id: "g2",
            type: "column",
            children: [
              {
                id: "p3",
                type: "block",
                content: { file: { path: "/home/u/sigo/README.md", "x-line": 3 } },
              },
              { id: "p4", type: "block", content: null },
            ],
          },
        },
      ],
    },
    {
      id: "sp2",
      name: null,
      tabs: [
        {
          id: "tb3",
          root: {
            id: "tb3",
            type: "row",
            children: [{ id: "p5", type: "block", content: { terminal: "t5" } }],
          },
        },
      ],
    },
  ],
  focus: { space: "sp1", "x-cursor": [1, 2] },
};

const VERSION = 7;

type Edit = {
  name: string;
  description: string;
  version?: number;
  intent: Record<string, unknown>;
};

export const EDITS: Edit[] = [
  {
    name: "split-pane-right",
    description: "Split p1 to the right with terminal t9.",
    intent: {
      kind: "split-pane",
      id: uuid(1),
      spaceId: "sp1",
      tabId: "tb1",
      paneId: "p1",
      terminal: "t9",
      direction: "right",
    },
  },
  {
    name: "split-pane-down",
    description: "Split p2 downward; the new group keeps p2's weight.",
    intent: {
      kind: "split-pane",
      id: uuid(2),
      spaceId: "sp1",
      tabId: "tb1",
      paneId: "p2",
      terminal: "t9",
      direction: "down",
    },
  },
  {
    name: "split-pane-missing-target",
    description: "A missing Pane is obsolete; nothing is written.",
    intent: {
      kind: "split-pane",
      id: uuid(3),
      spaceId: "sp1",
      tabId: "tb1",
      paneId: "nope",
      terminal: "t9",
      direction: "right",
    },
  },
  {
    name: "open-file-pane",
    description: "Open a File Pane beside p2.",
    intent: {
      kind: "open-file-pane",
      id: uuid(4),
      spaceId: "sp1",
      tabId: "tb1",
      paneId: "p2",
      path: "/home/u/sigo/src/main.ts",
      direction: "right",
    },
  },
  {
    name: "open-file-pane-existing",
    description: "The same path is already open in the Tab: focus it, write nothing.",
    intent: {
      kind: "open-file-pane",
      id: uuid(5),
      spaceId: "sp1",
      tabId: "tb2",
      paneId: "p4",
      path: "/home/u/sigo/README.md",
      direction: "down",
    },
  },
  {
    name: "close-pane",
    description: "Close p2; siblings and unknown nodes stay.",
    intent: { kind: "close-pane", spaceId: "sp1", tabId: "tb1", paneId: "p2" },
  },
  {
    name: "close-last-pane",
    description: "Closing the only Pane removes its Tab and then its Space.",
    intent: { kind: "close-pane", spaceId: "sp2", tabId: "tb3", paneId: "p5", disposition: "end" },
  },
  {
    name: "close-tab",
    description: "Close tb2.",
    intent: { kind: "close-tab", spaceId: "sp1", tabId: "tb2" },
  },
  {
    name: "close-last-tab",
    description: "Closing the last Tab removes the Space.",
    intent: { kind: "close-tab", spaceId: "sp2", tabId: "tb3", disposition: "keep" },
  },
  {
    name: "rename-space",
    description: "Rename a Space.",
    intent: { kind: "rename", spaceId: "sp1", name: "Sigo app" },
  },
  {
    name: "rename-space-unchanged",
    description: "Same name: settled without a write.",
    intent: { kind: "rename", spaceId: "sp1", name: "sigo" },
  },
  {
    name: "rename-space-clear",
    description: "An empty name restores auto-naming.",
    intent: { kind: "rename", spaceId: "sp1", name: "" },
  },
  {
    name: "rename-tab",
    description: "Rename a Tab, including one without a name.",
    intent: { kind: "rename", spaceId: "sp1", tabId: "tb2", name: "docs" },
  },
  {
    name: "move-tab-clamped",
    description: "Index beyond the end clamps to the last position.",
    intent: { kind: "move-tab", spaceId: "sp1", tabId: "tb1", index: 9 },
  },
  {
    name: "resize-split",
    description: "Set weights of every child of g1, keeping other size fields.",
    intent: {
      kind: "resize-split",
      spaceId: "sp1",
      tabId: "tb1",
      splitId: "g1",
      sizes: [
        { id: "p1", weight: 3 },
        { id: "p2", weight: 1.5 },
        { id: "w1", weight: 0.5 },
      ],
    },
  },
  {
    name: "resize-split-stale",
    description: "Children no longer match: obsolete.",
    intent: {
      kind: "resize-split",
      spaceId: "sp1",
      tabId: "tb1",
      splitId: "g1",
      sizes: [
        { id: "p1", weight: 1 },
        { id: "p2", weight: 1 },
      ],
    },
  },
  {
    name: "reorder-spaces",
    description: "Reorder Spaces.",
    intent: { kind: "reorder-spaces", order: ["sp2", "sp1"] },
  },
  {
    name: "reorder-spaces-stale",
    description: "A different ID set is obsolete.",
    intent: { kind: "reorder-spaces", order: ["sp1"] },
  },
  {
    name: "move-pane-left",
    description: "Move p2 to the left of p1.",
    intent: {
      kind: "move-pane",
      id: uuid(6),
      spaceId: "sp1",
      tabId: "tb1",
      paneId: "p2",
      target: { paneId: "p1", zone: "left" },
    },
  },
  {
    name: "move-pane-swap",
    description: "Center swaps two Panes.",
    intent: {
      kind: "move-pane",
      spaceId: "sp1",
      tabId: "tb1",
      paneId: "p1",
      target: { paneId: "p2", zone: "center" },
    },
  },
  {
    name: "move-pane-root-bottom",
    description: "Move p1 to the bottom edge of the Tab root.",
    intent: {
      kind: "move-pane",
      id: uuid(7),
      spaceId: "sp1",
      tabId: "tb1",
      paneId: "p1",
      target: { paneId: "root", zone: "bottom" },
    },
  },
  {
    name: "version-conflict",
    description: "A stale version is a conflict and returns the current document.",
    version: VERSION - 1,
    intent: { kind: "rename", spaceId: "sp1", name: "late" },
  },
  {
    name: "missing-space",
    description: "An unknown Space is obsolete.",
    intent: { kind: "close-tab", spaceId: "sp9", tabId: "tb1" },
  },
];

export const CREATES: Edit[] = [
  {
    name: "create-in-new-space",
    description: "A new Space named by the request, at the launch directory.",
    intent: {
      kind: "create-terminal",
      id: uuid(11),
      placement: { kind: "space", name: " Work ", folder: "/home/u/work" },
      run: { kind: "shell" },
      worktree: null,
    },
  },
  {
    name: "create-in-new-tab",
    description: "A new Tab named after the task.",
    intent: {
      kind: "create-terminal",
      id: uuid(12),
      placement: { kind: "tab", spaceId: "sp1" },
      run: { kind: "command", command: "npm test" },
      worktree: null,
      name: "tests",
    },
  },
  {
    name: "create-split",
    description: "A split beside p1 titled by the task.",
    intent: {
      kind: "create-terminal",
      id: uuid(13),
      placement: { kind: "split", spaceId: "sp1", tabId: "tb1", paneId: "p1", direction: "down" },
      run: { kind: "shell" },
      worktree: null,
      name: "logs",
    },
  },
  {
    name: "create-split-missing-pane",
    description: "The target Pane is gone: obsolete.",
    intent: {
      kind: "create-terminal",
      id: uuid(14),
      placement: {
        kind: "split",
        spaceId: "sp1",
        tabId: "tb1",
        paneId: "gone",
        direction: "right",
      },
      run: { kind: "shell" },
      worktree: null,
    },
  },
];

export const STARTED = { address: "t42", cwd: "/home/u/sigo" };

export function parseEdit(edit: Edit): LayoutEdit {
  return layoutEditSchema.parse({
    coreId: "core-1",
    version: edit.version ?? VERSION,
    intent: edit.intent,
  });
}

function documents(before: unknown, written: { value?: LayoutSnapshot }): CoreDocuments {
  return {
    read: async () => ({ version: VERSION, value: structuredClone(before) }),
    write: async (_name, version, value) => {
      written.value = value;
      return { kind: "result", value: { version: version + 1 } };
    },
  };
}

const launcher: TerminalLauncher = {
  cwd: async () => STARTED.cwd,
  folder: async (folder) => folder,
  homeDirectory: async () => "/home/u",
  addWorktree: async () => ({ rejected: "failed" }),
  run: async () => STARTED,
  kill: async () => {},
};

/** Apply one edit to `before` and describe the outcome without the echoed snapshot. */
export async function applyEdit(before: unknown, edit: Edit) {
  const written: { value?: LayoutSnapshot } = {};
  const store = documents(before, written);
  const request = parseEdit(edit);
  const result =
    request.intent.kind === "create-terminal"
      ? await createTerminal(store, launcher, "/bin/zsh", { ...request, intent: request.intent })
      : await editLayout(store, request);
  // The echoed snapshot is either `before` or the written document, both already in the vector.
  const outcome = Object.fromEntries(Object.entries(result).filter(([key]) => key !== "snapshot"));
  return { outcome, after: written.value ?? null };
}

export async function layoutVectors() {
  const cases = [];
  for (const edit of [...EDITS, ...CREATES])
    cases.push({ ...edit, version: edit.version ?? VERSION, ...(await applyEdit(BEFORE, edit)) });
  return {
    description:
      "Layout intents on the `herdr-app` document (contexts/layout/src/server). Each case applies `intent` at `version` to `before` (stored at version 7). `after` is the document written back, or null when nothing is written; compare it as ordered JSON: unknown fields keep their position and new fields append. `outcome` is the edit result without the echoed snapshot. Create cases start terminal `started` before placing it.",
    documentVersion: VERSION,
    before: BEFORE,
    started: STARTED,
    cases,
  };
}
