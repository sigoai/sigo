import { SHORTCUT_ACTIONS } from "@sigo/keymap";
import { NO_INBOX_MARK, type InboxEntry } from "@sigo/terminals/contract";
import { describe, expect, test, vi } from "vitest";

import {
  filterPaletteRows,
  highlightMatch,
  newSpaceTarget,
  spacePaletteRows,
  terminalPaletteRows,
} from "./command-palette.ts";
import { createShortcutConfiguration } from "./shortcut-configuration.ts";
import { terminalSpaceKey } from "./terminal-spaces.ts";

// Cmd+K row data (SIGO-106): Inbox entries + regular live terminals, Spaces, actions; queries split on whitespace, CJK matches by substring.

const environmentId = "env-1";

const cores = [
  {
    coreId: "core-1",
    name: "main",
    terminals: [
      { address: "t1", name: "zsh", title: "", state: "live" as const },
      { address: "t2", name: "pnpm dev", title: "", state: "live" as const },
      { address: "t3", name: "finished", title: "", state: "finished" as const },
    ],
  },
];

function entry(overrides: Partial<InboxEntry>): InboxEntry {
  return {
    reference: { environmentId, coreId: "core-1", address: "t2" },
    createdAt: 1,
    group: "attention",
    state: "blocked",
    title: "SIGO-13 收尾",
    agent: "claude",
    kind: "question",
    message: "推进 done 吗？",
    progress: null,
    since: 2,
    turn: 1,
    parent: null,
    cwd: "/repo/sigo",
    request: null,
    mark: NO_INBOX_MARK,
    ...overrides,
  };
}

describe("终端行", () => {
  test("Inbox 条目在前，普通 live 终端补在后面，同地址不重复，finished 不列", () => {
    const rows = terminalPaletteRows({
      environmentId,
      computer: "MacBook Pro",
      cores,
      entries: [entry({})],
      spaceNames: new Map([[terminalSpaceKey("core-1", "t1"), "高层"]]),
    });
    expect(rows.map(({ title }) => title)).toEqual(["SIGO-13 收尾", "zsh"]);
    expect(rows[0]).toMatchObject({
      meta: "MacBook Pro · sigo",
      status: "attention",
      tile: "SIGO-13 收尾",
    });
    expect(rows[1]).toMatchObject({
      meta: "MacBook Pro · 高层",
      status: null,
      tile: "高层",
      reference: { environmentId, coreId: "core-1", address: "t1" },
    });
  });

  test("hc machine 目标的终端行带机器名，可按机器名搜索（SIGO-195 review A1）", () => {
    const machineCores = [
      ...cores,
      {
        coreId: "machine-1",
        name: "tx",
        machine: { id: "machine-1", name: "tx", state: "connected" },
        terminals: [{ address: "m1", name: "remote", title: "", state: "live" as const }],
      },
    ];
    const rows = terminalPaletteRows({
      environmentId,
      computer: "MacBook Pro",
      cores: machineCores as never,
      entries: [
        entry({
          reference: { environmentId, coreId: "machine-1", address: "m2" },
          title: "远端任务",
        }),
      ],
      spaceNames: new Map(),
    });
    expect(rows.map(({ reference, meta }) => [reference.coreId, meta]).slice(0, 3)).toEqual([
      ["machine-1", "MacBook Pro · tx · sigo"],
      ["core-1", "MacBook Pro"],
      ["core-1", "MacBook Pro"],
    ]);
    expect(rows.at(-1)?.meta).toBe("MacBook Pro · tx");
    expect(filterPaletteRows(rows, "tx").map(({ title }) => title)).toEqual(["远端任务", "remote"]);
  });

  test("别的环境的 Inbox 条目不进当前电脑的结果", () => {
    const rows = terminalPaletteRows({
      environmentId,
      computer: "MacBook Pro",
      cores,
      entries: [entry({ reference: { environmentId: "env-2", coreId: "core-1", address: "t2" } })],
      spaceNames: new Map(),
    });
    expect(rows.map(({ title }) => title)).toEqual(["zsh", "pnpm dev"]);
  });

  test("omits Scratch terminals from command palette terminal rows until scratch metadata is cleared (SIGO-605)", () => {
    const withScratch = [
      {
        coreId: "core-1",
        name: "main",
        terminals: [
          { address: "t1", name: "zsh", title: "", state: "live" as const },
          {
            address: "s1",
            name: "scratch-shell",
            title: "scratch",
            state: "live" as const,
            scratch: { root: "/repo/sigo" },
          },
        ],
      },
    ];
    const hiddenRows = terminalPaletteRows({
      environmentId,
      computer: "MacBook Pro",
      cores: withScratch,
      entries: [
        entry({
          reference: { environmentId, coreId: "core-1", address: "s1" },
          title: "Stale scratch entry",
        }),
      ],
      spaceNames: new Map(),
    });
    expect(hiddenRows.map(({ reference }) => reference.address)).toEqual(["t1"]);

    const promoted = [
      {
        coreId: "core-1",
        name: "main",
        terminals: [
          { address: "t1", name: "zsh", title: "", state: "live" as const },
          {
            address: "s1",
            name: "scratch-shell",
            title: "scratch",
            state: "live" as const,
          },
        ],
      },
    ];
    const promotedRows = terminalPaletteRows({
      environmentId,
      computer: "MacBook Pro",
      cores: promoted,
      entries: [],
      spaceNames: new Map(),
    });
    expect(promotedRows.map(({ reference }) => reference.address)).toEqual(["t1", "s1"]);
  });
});

describe("Toggle Scratch command (SIGO-605)", () => {
  test("matches Toggle Scratch when searching scratch and resolves its platform shortcut hint", () => {
    const [label, target, condition] = SHORTCUT_ACTIONS["toggle-scratch"];
    const ua = vi.spyOn(navigator, "userAgent", "get");
    try {
      ua.mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
      const macConfig = createShortcutConfiguration(false, ["toggle-scratch"], []);
      const macBindings = macConfig.labels("toggle-scratch");
      expect(macBindings).toEqual(["⌃`"]);

      ua.mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
      const linuxConfig = createShortcutConfiguration(false, ["toggle-scratch"], []);
      const linuxBindings = linuxConfig.labels("toggle-scratch");
      expect(linuxBindings).toEqual(["Ctrl+`"]);

      const matched = filterPaletteRows(
        [
          {
            id: "toggle-scratch",
            label,
            bindings: macBindings,
            searchText: ["toggle-scratch", label, target, condition, ...macBindings]
              .join(" ")
              .toLowerCase(),
          },
          {
            id: "new-tab",
            label: SHORTCUT_ACTIONS["new-tab"][0],
            bindings: [],
            searchText: "new-tab new tab",
          },
        ],
        "scratch",
      );
      expect(matched).toHaveLength(1);
      expect(matched[0]?.id).toBe("toggle-scratch");
      expect(matched[0]?.label).toBe("Toggle Scratch");
    } finally {
      ua.mockRestore();
    }
  });
});

describe("查询", () => {
  test("按空白拆词，逐词子串匹配；中文和电脑名都能搜", () => {
    const rows = terminalPaletteRows({
      environmentId,
      computer: "MacBook Pro",
      cores,
      entries: [entry({})],
      spaceNames: new Map([[terminalSpaceKey("core-1", "t1"), "高层"]]),
    });
    expect(filterPaletteRows(rows, "SIGO")).toHaveLength(1);
    expect(filterPaletteRows(rows, "高层").map(({ title }) => title)).toEqual(["zsh"]);
    expect(filterPaletteRows(rows, "macbook 高层").map(({ title }) => title)).toEqual(["zsh"]);
    expect(filterPaletteRows(rows, "macbook sigo")).toHaveLength(1);
    expect(filterPaletteRows(rows, "不存在的")).toHaveLength(0);
    expect(filterPaletteRows(rows, "  ")).toHaveLength(rows.length);
  });

  test("Space 行带电脑名，同名 Space 才带 core 名", () => {
    const rows = spacePaletteRows(
      [
        { coreId: "core-1", spaceId: "sp-1", name: "sigo", core: undefined, nested: false },
        { coreId: "core-2", spaceId: "sp-2", name: "sigo", core: "work", nested: false },
      ],
      "MacBook Pro",
      "env-1",
    );
    expect(rows.map(({ meta }) => meta)).toEqual(["MacBook Pro", "MacBook Pro · work"]);
    // Row records the computer it belongs to: selecting it opens the Space on that computer (SIGO-112).
    expect(rows.map(({ environmentId }) => environmentId)).toEqual(["env-1", "env-1"]);
    expect(filterPaletteRows(rows, "pro work")).toHaveLength(1);
  });

  test("hc machine 的 Space 行带机器名，同名 Space 可按机器区分（SIGO-195 review A1）", () => {
    const rows = spacePaletteRows(
      [
        {
          coreId: "machine-1",
          spaceId: "sp-1",
          name: "sigo",
          core: undefined,
          machine: { name: "tx", state: "connected", since: null, why: null },
          nested: false,
        },
        {
          coreId: "machine-2",
          spaceId: "sp-2",
          name: "sigo",
          core: undefined,
          machine: { name: "vps", state: "connected", since: null, why: null },
          nested: false,
        },
      ],
      "MacBook Pro",
      "env-1",
    );
    expect(rows.map(({ meta }) => meta)).toEqual(["MacBook Pro · tx", "MacBook Pro · vps"]);
    expect(filterPaletteRows(rows, "tx").map(({ spaceId }) => spaceId)).toEqual(["sp-1"]);
  });
});

describe("新建 Space 落点（SIGO-97 B7/B8）", () => {
  const directoryOf = (environmentId: string) => ({ environmentId, name: environmentId, cores });
  const local = { local: true, status: "online" as const, directory: directoryOf("env-local") };
  const remote = { local: false, status: "online" as const, directory: directoryOf("env-vps") };
  const offline = { local: false, status: "offline" as const, directory: undefined };

  test("全部电脑时落本机，用它的第一个 core", () => {
    expect(newSpaceTarget([remote, local], false)).toMatchObject({
      directory: { environmentId: "env-local" },
      coreId: "core-1",
    });
  });

  test("筛选到一台时落那台，用它的第一个 core", () => {
    expect(newSpaceTarget([remote], true)).toMatchObject({
      directory: { environmentId: "env-vps" },
      coreId: "core-1",
    });
  });

  test("焦点终端在第二个 core：⌘K 落那个 core（SIGO-197 review H2）", () => {
    const twoCores = {
      local: false,
      status: "online" as const,
      directory: {
        environmentId: "env-vps",
        name: "vps",
        cores: [...cores, { ...cores[0]!, coreId: "core-2", name: "second" }],
      },
    };
    expect(
      newSpaceTarget([twoCores], true, { environmentId: "env-vps", coreId: "core-2" }),
    ).toMatchObject({ coreId: "core-2" });
    // Focused terminal belongs to another computer: still fall back to this computer's first core.
    expect(
      newSpaceTarget([twoCores], true, { environmentId: "env-local", coreId: "core-2" }),
    ).toMatchObject({ coreId: "core-1" });
  });

  test("没有焦点终端时用选中 Space 的 core，再退回第一个 core（SIGO-195 review A2）", () => {
    const twoCores = {
      local: false,
      status: "online" as const,
      directory: {
        environmentId: "env-vps",
        name: "vps",
        cores: [...cores, { ...cores[0]!, coreId: "core-2", name: "second" }],
      },
    };
    expect(
      newSpaceTarget([twoCores], true, undefined, {
        environmentId: "env-vps",
        coreId: "core-2",
      }),
    ).toMatchObject({ coreId: "core-2" });
    // Focused terminal takes precedence over the selected Space.
    expect(
      newSpaceTarget(
        [twoCores],
        true,
        { environmentId: "env-vps", coreId: "core-1" },
        { environmentId: "env-vps", coreId: "core-2" },
      ),
    ).toMatchObject({ coreId: "core-1" });
  });

  test("落点没有目录或没有 core 时不能新建", () => {
    expect(newSpaceTarget([offline], true)).toBeUndefined();
    expect(newSpaceTarget([remote], false)).toBeUndefined();
    const empty = {
      local: true,
      status: "online" as const,
      directory: { ...directoryOf("x"), cores: [] },
    };
    expect(newSpaceTarget([empty], false)).toBeUndefined();
  });

  test("目录缓存仍在时，离线电脑和断线机器不能新建 Space", () => {
    const offlineComputer = { ...remote, status: "offline" as const };
    const disconnectedMachine = {
      ...remote,
      status: "online" as const,
      directory: {
        ...remote.directory,
        cores: [
          {
            ...cores[0]!,
            machine: {
              id: "box",
              name: "box",
              state: "disconnected",
              since: null,
              why: null,
              host: null,
              version: null,
            },
          },
        ],
      },
    };
    expect(newSpaceTarget([offlineComputer], true)).toBeUndefined();
    expect(newSpaceTarget([disconnectedMachine], true)).toBeUndefined();
  });
});

describe("命中高亮（SIGO-97 B10）", () => {
  test("标出标题里第一处命中，大小写不敏感，保留原文大小写", () => {
    expect(highlightMatch("zsh — herd-13", "herd")).toEqual({
      pre: "zsh — ",
      hit: "herd",
      post: "-13",
    });
    expect(highlightMatch("SIGO-13 收尾", "sigo")).toEqual({
      pre: "",
      hit: "SIGO",
      post: "-13 收尾",
    });
  });

  test("多个词取标题里命中的最长那个；中文按子串", () => {
    expect(highlightMatch("pnpm dev — herdbeat-web", "web herdbeat")).toEqual({
      pre: "pnpm dev — ",
      hit: "herdbeat",
      post: "-web",
    });
    expect(highlightMatch("新建终端", "终端")).toEqual({ pre: "新建", hit: "终端", post: "" });
  });

  test("只命中副标题或空查询时不标", () => {
    expect(highlightMatch("zsh", "macbook")).toEqual({ pre: "zsh", hit: "", post: "" });
    expect(highlightMatch("zsh", "  ")).toEqual({ pre: "zsh", hit: "", post: "" });
  });
});
