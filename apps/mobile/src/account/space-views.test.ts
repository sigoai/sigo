import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import {
  findOpenedSpace,
  layoutFailureState,
  spaceTabs,
  terminalLabel,
  terminalScreenTitle,
  unplacedTerminals,
} from "./space-views.ts";

const directory: TerminalDirectory = {
  environmentId: "env-a",
  name: "MacBook Pro",
  cores: [
    {
      coreId: "core-a",
      name: "default",
      terminals: [
        { terminalId: "t1", name: "编辑器", title: "", state: "live", cwd: "/Users/z/repos/sigo" },
        { terminalId: "t2", name: null, title: "日志", state: "finished" },
      ],
    },
  ],
};

const layout: LayoutView = {
  version: 7,
  value: {
    spaces: [
      {
        id: "sp-main",
        name: "sigo",
        folder: "/repos/sigo",
        tabs: [
          {
            id: "tab-a",
            name: "开发",
            root: {
              id: "row-a",
              type: "row",
              children: [
                { id: "pane-a", type: "block", content: { terminal: "t1" } },
                { id: "pane-b", type: "block", content: { terminal: "t2" } },
              ],
            },
          },
          {
            id: "tab-b",
            name: null,
            root: { id: "pane-c", type: "block", content: { terminal: "t9" } },
          },
        ],
      },
    ],
  },
};

function space(spaceId: string, nested: boolean): ComputerSpace {
  return {
    coreId: "core-a",
    spaceId,
    name: spaceId,
    core: undefined,
    nested,
  };
}

describe("spaceTabs", () => {
  test("keeps different pane names for the same terminal and falls back after clearing", () => {
    const namedLayout = structuredClone(layout);
    namedLayout.value!.spaces[0]!.tabs[0]!.root.children = [
      { id: "pane-a", type: "block", title: "Review", content: { terminal: "t1" } },
      { id: "pane-b", type: "block", title: "构建 🚀", content: { terminal: "t1" } },
      { id: "pane-c", type: "block", title: null, content: { terminal: "t1" } },
    ];

    const [tab] = spaceTabs(namedLayout, "sp-main", directory, "core-a");

    expect(tab?.panes.map(({ address, label }) => ({ address, label }))).toEqual([
      { address: "t1", label: "Review" },
      { address: "t1", label: "构建 🚀" },
      { address: "t1", label: "编辑器" },
    ]);
  });

  test("按布局顺序给出标签和窗格，终端目录里的名字与运行状态对齐", () => {
    expect(spaceTabs(layout, "sp-main", directory, "core-a")).toEqual([
      {
        id: "tab-a",
        name: "开发",
        panes: [
          {
            address: "t1",
            label: "编辑器",
            live: true,
            place: { folder: "sigo", computer: "MacBook Pro" },
          },
          { address: "t2", label: "日志", live: false, place: { computer: "MacBook Pro" } },
        ],
      },
      {
        id: "tab-b",
        name: "Terminal",
        panes: [{ address: "t9", label: "t9", live: false }],
      },
    ]);
  });

  test("布局里没有这个 Space 时返回空，不把目录终端当成 Space", () => {
    expect(spaceTabs(layout, "sp-gone", directory, "core-a")).toEqual([]);
    expect(spaceTabs(undefined, "sp-main", directory, "core-a")).toEqual([]);
  });

  test("机器目标的布局地址原样透传，并用该机器 core 的目录取名字和运行状态", () => {
    const machineDirectory: TerminalDirectory = {
      environmentId: "env-a",
      name: "MacBook Pro",
      cores: [
        {
          coreId: "machine-id",
          name: "tx",
          machine: {
            id: "m-tx",
            name: "tx",
            state: "connected",
            since: null,
            why: null,
            host: null,
            version: "0.1.16",
          },
          terminals: [{ terminalId: "t1", name: "远端 shell", title: "", state: "live" }],
        },
      ],
    };
    const machineLayout: LayoutView = {
      version: 1,
      value: {
        spaces: [
          {
            id: "sp-tx",
            name: "tx 远端",
            folder: "/home/ubuntu",
            tabs: [
              {
                id: "tab-tx",
                name: "远端标签",
                root: { id: "pane-tx", type: "block", content: { terminal: "t1" } },
              },
            ],
          },
        ],
      },
    };
    expect(spaceTabs(machineLayout, "sp-tx", machineDirectory, "machine-id")).toEqual([
      {
        id: "tab-tx",
        name: "远端标签",
        panes: [
          { address: "t1", label: "远端 shell", live: true, place: { computer: "MacBook Pro" } },
        ],
      },
    ]);
  });

  test("projects File panes and unknown blocks as non-destructive placeholders without mutating the layout", () => {
    const fileAndUnknownLayout: LayoutView = {
      version: 9,
      value: {
        spaces: [
          {
            id: "sp-files",
            name: "sigo",
            folder: "/repos/sigo",
            tabs: [
              {
                id: "tab-mixed",
                name: "Mixed",
                root: {
                  id: "row-mixed",
                  type: "row",
                  children: [
                    { id: "p-t1", type: "block", content: { terminal: "t1" } },
                    {
                      id: "p-file",
                      type: "block",
                      content: { file: { path: "/repos/sigo/src/workspace-layout.tsx" } },
                    },
                    {
                      id: "p-custom",
                      type: "block",
                      content: { widget: { id: "w1" } },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    };
    const snapshotBefore = JSON.stringify(fileAndUnknownLayout);
    expect(spaceTabs(fileAndUnknownLayout, "sp-files", directory, "core-a")).toEqual([
      {
        id: "tab-mixed",
        name: "Mixed",
        panes: [
          {
            address: "t1",
            label: "编辑器",
            live: true,
            place: { folder: "sigo", computer: "MacBook Pro" },
          },
        ],
        placeholders: [
          {
            id: "p-file",
            kind: "file",
            label: "workspace-layout.tsx",
            sub: "File pane · View on computer",
          },
          {
            id: "p-custom",
            kind: "unknown",
            label: "Unsupported pane",
            sub: "Preserved in shared layout",
          },
        ],
      },
    ]);
    expect(JSON.stringify(fileAndUnknownLayout)).toBe(snapshotBefore);
  });
});

describe("findOpenedSpace", () => {
  test("打开着的 Space 还在 rows 里时返回它，另一端关掉后返回 undefined", () => {
    const rows = [space("sp-main", false), space("sp-wt", true)];
    expect(findOpenedSpace(rows, { coreId: "core-a", spaceId: "sp-wt" })).toEqual(
      space("sp-wt", true),
    );
    expect(findOpenedSpace(rows, { coreId: "core-a", spaceId: "sp-gone" })).toBeUndefined();
    expect(findOpenedSpace(rows, undefined)).toBeUndefined();
  });
});

describe("layoutFailureState", () => {
  test("机器断开只归到机器，不让整台电脑显示全局布局失败", () => {
    const cores = [{ coreId: "local" }, { coreId: "machine", machine: { name: "tx" } }];
    expect(layoutFailureState(cores, new Set(["machine"]))).toEqual({
      failed: false,
      failedCoreIds: new Set(["machine"]),
    });
    expect(layoutFailureState(cores, new Set(["local"]))).toEqual({
      failed: true,
      failedCoreIds: new Set(["local"]),
    });
  });

  test("没有本机 core 时沿用整台电脑的失败提示", () => {
    const cores = [{ coreId: "machine", machine: { name: "tx" } }];
    expect(layoutFailureState(cores, new Set(["machine"])).failed).toBe(true);
  });
});

describe("unplacedTerminals", () => {
  test("只列布局没有引用且仍在运行的终端", () => {
    const directory: TerminalDirectory = {
      environmentId: "env-a",
      name: "MacBook Pro",
      cores: [
        {
          coreId: "core-a",
          name: "default",
          terminals: [
            { terminalId: "t1", name: "已放入 Space", title: "", state: "live" },
            { terminalId: "t2", name: "临时", title: "", state: "live" },
            { terminalId: "t3", name: "已结束", title: "", state: "finished" },
          ],
        },
      ],
    };
    const onePaneLayout: LayoutView = {
      version: 1,
      value: {
        spaces: [
          {
            id: "sp-one",
            name: "one",
            folder: "/",
            tabs: [
              {
                id: "tab-one",
                name: "one",
                root: { id: "pane-one", type: "block", content: { terminal: "t1" } },
              },
            ],
          },
        ],
      },
    };
    expect(
      unplacedTerminals(directory, [onePaneLayout]).map(({ terminal }) => terminal.terminalId),
    ).toEqual(["t2"]);
    expect(unplacedTerminals(directory, [undefined])).toEqual([]);
    // Before its first Space a core has a layout without a value.
    expect(
      unplacedTerminals(directory, [{ version: 0, value: null }]).map(
        ({ terminal }) => terminal.terminalId,
      ),
    ).toEqual(["t1", "t2"]);
  });
});

describe("terminalLabel and terminalScreenTitle", () => {
  const antigravity = { key: "antigravity", name: "Antigravity", agent: true };

  test("strips Antigravity CLI and attention prefixes from terminal and header titles", () => {
    expect(
      terminalLabel({
        terminalId: "t126",
        name: null,
        title: "Antigravity CLI · Remove Antigravity title prefix",
        program: antigravity,
      }),
    ).toBe("Remove Antigravity title prefix");

    expect(
      terminalScreenTitle({
        terminal: {
          name: null,
          title: "⚑ 1 needs you · Antigravity CLI · Remove Antigravity title prefix",
          program: antigravity,
        },
        inboxTitle: "Antigravity CLI · Remove Antigravity title prefix",
        fallbackTitle: "Antigravity",
        terminalId: "t126",
      }),
    ).toBe("Remove Antigravity title prefix");

    // Unnamed Antigravity live title must not shadow a telling Inbox title.
    expect(
      terminalScreenTitle({
        terminal: {
          name: null,
          title: "⚑ 1 needs you · Antigravity CLI",
          program: antigravity,
        },
        inboxTitle: "First prompt title",
        fallbackTitle: "Antigravity",
        terminalId: "t126",
      }),
    ).toBe("First prompt title");

    // Deep links carry only the terminal address, so keep the default agent title instead of t126.
    expect(
      terminalScreenTitle({
        terminal: {
          name: null,
          title: "Antigravity",
          program: antigravity,
        },
        inboxTitle: undefined,
        fallbackTitle: "t126",
        terminalId: "t126",
      }),
    ).toBe("Antigravity");

    // Explicit terminal names stay verbatim.
    expect(
      terminalScreenTitle({
        terminal: {
          name: "Custom name",
          title: "Antigravity CLI · Summarized",
          program: antigravity,
        },
        inboxTitle: "Summarized",
        fallbackTitle: "Summarized",
        terminalId: "t126",
      }),
    ).toBe("Custom name");
  });
});
