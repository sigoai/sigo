import { describe, expect, test } from "vitest";

import type { ComputerSpace } from "./computer-spaces.ts";
import {
  canSplit,
  createTerminalIntent,
  defaultTarget,
  createFailure,
  dialogComputers,
  parseWorktreeDraft,
  presetOf,
  reconcileTerminalCreation,
  shouldAcceptCreateReceipt,
  terminalTargets,
  worktreeFailure,
  type PendingTerminalCreation,
} from "./new-terminal.ts";

const spaces: ComputerSpace[] = [
  {
    coreId: "core",
    spaceId: "sp-sigo",
    name: "sigo",
    core: undefined,
    nested: false,
    repository: {
      commonDir: "/r/sigo/.git",
      path: "/r/sigo",
      branch: "main",
      behind: undefined,
      linked: false,
      worktrees: [
        { path: "/r/sigo", branch: "main", head: "1234567" },
        { path: "/r/sigo.worktrees/sigo-13", branch: null, head: "abcdef0" },
      ],
    },
  },
  { coreId: "core", spaceId: "sp-misc", name: "misc", core: undefined, nested: false },
];

const home = { environmentId: "env-home", name: "MacBook Pro" };
const tokyo = { environmentId: "env-tokyo", name: "vps-tokyo" };
const tokyoSpaces: ComputerSpace[] = [
  { coreId: "core", spaceId: "sp-sigo", name: "sigo", core: undefined, nested: false },
];

describe("新建终端的落点", () => {
  test("有仓库的 Space 每个工作树一项，没有仓库的 Space 一项（主目录，标识为 null）", () => {
    const targets = terminalTargets(home, spaces);
    expect(
      targets.map(({ spaceName, worktree, worktreeName, branch }) => [
        spaceName,
        worktree,
        worktreeName,
        branch,
      ]),
    ).toEqual([
      ["sigo", "/r/sigo", "sigo", "main"],
      ["sigo", "/r/sigo.worktrees/sigo-13", "sigo-13", "abcdef0"],
      ["misc", null, undefined, undefined],
    ]);
  });

  test("默认落点取焦点终端所在的工作树，不在工作树里时取该 Space 的主工作树", () => {
    const targets = terminalTargets(home, spaces);
    const current = { environmentId: "env-home", coreId: "core", spaceId: "sp-sigo" };
    expect(
      defaultTarget(targets, { ...current, cwd: "/r/sigo.worktrees/sigo-13/src" })?.worktree,
    ).toBe("/r/sigo.worktrees/sigo-13");
    expect(defaultTarget(targets, { ...current, cwd: "/tmp" })?.worktree).toBe("/r/sigo");
    expect(
      defaultTarget(targets, { environmentId: "env-home", coreId: "core", spaceId: "sp-misc" })
        ?.spaceName,
    ).toBe("misc");
    expect(defaultTarget(targets, undefined)?.spaceName).toBe("sigo");
  });

  test("多台电脑的落点各带电脑名，键不冲突；默认落点按电脑区分同 id 的 Space", () => {
    const targets = [...terminalTargets(home, spaces), ...terminalTargets(tokyo, tokyoSpaces)];
    expect(new Set(targets.map(({ key }) => key)).size).toBe(targets.length);
    const remote = targets.at(-1);
    expect(remote).toMatchObject({
      environmentId: "env-tokyo",
      computer: "vps-tokyo",
      spaceId: "sp-sigo",
      worktree: null,
    });
    expect(
      defaultTarget(targets, { environmentId: "env-tokyo", coreId: "core", spaceId: "sp-sigo" }),
    ).toBe(remote);
  });
});

describe("运行预设", () => {
  test("命令框正好是预设命令时选中该预设，空命令是 shell，改过就是自定义", () => {
    expect(presetOf("claude")).toBe("claude");
    expect(presetOf("  codex ")).toBe("codex");
    expect(presetOf("")).toBe("shell");
    expect(presetOf("claude --model opus")).toBeUndefined();
  });
});

describe("create-terminal intent", () => {
  const [sigo, , misc] = terminalTargets(home, spaces);
  const focused = {
    environmentId: "env-home",
    coreId: "core",
    spaceId: "sp-sigo",
    tabId: "tb-1",
    paneId: "p-1",
  };
  const id = "00000000-0000-4000-8000-000000000001";

  test("新标签带工作树标识、命令和任务名；空命令只开 shell，空任务名不带", () => {
    if (!sigo || !misc) throw new Error("targets");
    expect(
      createTerminalIntent({
        id,
        target: sigo,
        placement: "tab",
        focused,
        command: " claude --model opus ",
        name: " SIGO-23 实现 ",
      }),
    ).toEqual({
      kind: "create-terminal",
      id,
      placement: { kind: "tab", spaceId: "sp-sigo" },
      run: { kind: "command", command: "claude --model opus" },
      worktree: "/r/sigo",
      name: "SIGO-23 实现",
    });
    expect(
      createTerminalIntent({ id, target: misc, placement: "tab", focused, command: "", name: "" }),
    ).toEqual({
      kind: "create-terminal",
      id,
      placement: { kind: "tab", spaceId: "sp-misc" },
      run: { kind: "shell" },
      worktree: null,
    });
  });

  test("拆分作用于焦点窗格；落点不在焦点窗格的 Space 时不能拆分", () => {
    if (!sigo || !misc) throw new Error("targets");
    expect(
      createTerminalIntent({ id, target: sigo, placement: "down", focused, command: "", name: "" })
        ?.placement,
    ).toEqual({
      kind: "split",
      spaceId: "sp-sigo",
      tabId: "tb-1",
      paneId: "p-1",
      direction: "down",
    });
    expect(canSplit(misc, focused)).toBe(false);
    expect(
      createTerminalIntent({
        id,
        target: misc,
        placement: "right",
        focused,
        command: "",
        name: "",
      }),
    ).toBeUndefined();
    expect(canSplit(sigo, undefined)).toBe(false);
  });

  test("另一台电脑上同 id 的 Space 不能拆分主区的焦点窗格，只能开新标签", () => {
    const [remote] = terminalTargets(tokyo, tokyoSpaces);
    if (!remote) throw new Error("targets");
    expect(canSplit(remote, focused)).toBe(false);
    expect(
      createTerminalIntent({
        id,
        target: remote,
        placement: "right",
        focused,
        command: "",
        name: "",
      }),
    ).toBeUndefined();
    expect(
      createTerminalIntent({ id, target: remote, placement: "tab", focused, command: "", name: "" })
        ?.placement,
    ).toEqual({ kind: "tab", spaceId: "sp-sigo" });
  });
});

describe("新建 worktree", () => {
  const [main, , misc] = terminalTargets(home, spaces);

  test("branch defaults to name; validates name and branch against contract rules", () => {
    expect(parseWorktreeDraft({ name: " sigo-23 ", branch: "" })).toEqual({
      newWorktree: { name: "sigo-23", branch: "sigo-23" },
    });
    expect(parseWorktreeDraft({ name: "sigo-23", branch: "feat/sigo-23" })).toEqual({
      newWorktree: { name: "sigo-23", branch: "feat/sigo-23" },
    });
    expect(parseWorktreeDraft({ name: "", branch: "x" })).toEqual({
      problem: "Enter a name for the new worktree.",
    });
    for (const name of ["../x", "/abs", "A", "a.b"])
      expect(parseWorktreeDraft({ name, branch: "ok" })).toEqual({
        problem:
          "Worktree name must use lowercase letters, numbers, -, and _ (up to 32 characters).",
      });
    for (const branch of ["-x", "@{-1}", "a b"])
      expect(parseWorktreeDraft({ name: "ok", branch })).toEqual({
        problem: "Invalid branch name. Try another one.",
      });
  });

  test("intent includes newWorktree; targets without a repository cannot create one", () => {
    if (!main || !misc) throw new Error("missing target");
    const newWorktree = { name: "sigo-23", branch: "feat/sigo-23" };
    const base = {
      id: crypto.randomUUID(),
      placement: "tab",
      focused: undefined,
      command: "",
      name: "",
    } as const;
    expect(createTerminalIntent({ ...base, target: main, newWorktree })).toMatchObject({
      worktree: "/r/sigo",
      newWorktree,
    });
    expect(createTerminalIntent({ ...base, target: main })).not.toHaveProperty("newWorktree");
    expect(createTerminalIntent({ ...base, target: misc, newWorktree })).toBeUndefined();
  });

  test("maps worktree failure codes to user-facing messages and ignores unknown codes", () => {
    expect(worktreeFailure("worktree_exists")).toBe(
      "A worktree directory or branch with that name already exists. Choose another name.",
    );
    expect(worktreeFailure("invalid_branch")).toBe("Invalid branch name. Try another one.");
    expect(worktreeFailure("toString")).toBeUndefined();
    expect(worktreeFailure(undefined)).toBeUndefined();
  });

  test("maps access and worktree failure codes to user-facing messages", () => {
    expect(createFailure("control_denied")).toBe(
      "This computer does not allow this device to create terminals.",
    );
    expect(createFailure("approval_pending")).toBe(
      "This computer has not approved this device yet. Approve it before creating terminals.",
    );
    expect(createFailure("invalid_branch")).toBe("Invalid branch name. Try another one.");
    expect(createFailure("constructor")).toBeUndefined();
    expect(createFailure(403)).toBeUndefined();
  });
});

describe("可选的电脑", () => {
  const directory = (environmentId: string, name: string) => ({
    environmentId,
    name,
    cores: [{ coreId: "core", name: "", terminals: [] }],
  });
  const computer = (
    environmentId: string,
    name: string,
    status: "online" | "offline" | "approval" | "refused",
    local = false,
  ) => ({
    environmentId,
    name,
    local,
    current: local,
    status,
    approvalCode: undefined,
    directory: directory(environmentId, name),
  });

  test("主区那台在前，其余只列在线的电脑；等批准、被拒、离线的不列", () => {
    const current = directory("env-home", "host");
    const listed = dialogComputers(current, [
      computer("env-home", "MacBook Pro", "online", true),
      computer("env-tokyo", "vps-tokyo", "online"),
      computer("env-wait", "waiting", "approval"),
      computer("env-no", "refused", "refused"),
      computer("env-off", "offline", "offline"),
    ]);
    expect(listed.map(({ environmentId, name }) => [environmentId, name])).toEqual([
      ["env-home", "MacBook Pro"],
      ["env-tokyo", "vps-tokyo"],
    ]);
    // Uses the directory name when Web has no computer list.
    expect(dialogComputers(current, []).map(({ name }) => name)).toEqual(["host"]);
  });
});

describe("创建终端结果未知核对与旧回执拦截（SIGO-260）", () => {
  const basePending: PendingTerminalCreation = {
    requestSeq: 1,
    startedGeneration: 1,
    knownAddresses: ["t7"],
    environmentId: "env-home",
    coreId: "core",
    spaceId: "sp-sigo",
    tabId: "tb-new",
    paneId: "p-new",
    name: "新建任务",
    layoutVersion: 1,
  };

  test("恢复后布局中出现目标 paneId 时确认已在布局建成", () => {
    const result = reconcileTerminalCreation(basePending, {
      directoryCore: {
        coreId: "core",
        name: "default",
        terminals: [
          { terminalId: "t7", name: null, title: "", state: "live" },
          { terminalId: "t8", name: null, title: "新建任务", state: "live" },
        ],
      },
      layout: {
        version: 2,
        value: {
          spaces: [
            {
              id: "sp-sigo",
              tabs: [
                {
                  id: "tb-new",
                  root: { id: "p-new", type: "block", content: { terminal: "t8" } },
                },
              ],
            },
          ],
        },
      },
      coreStatus: { state: "connected", generation: 2, freshness: "fresh", lastSyncedAt: 200 },
      directorySyncedAfterUnknown: true,
    });
    expect(result).toEqual({
      status: "found_in_layout",
      paneId: "p-new",
      tabId: "tb-new",
      address: "t8",
    });
  });

  test("terminal.run 成功但 doc.set 未执行时，经恢复后的共享目录发现新增终端并阻止重复创建", () => {
    const result = reconcileTerminalCreation(basePending, {
      directoryCore: {
        coreId: "core",
        name: "default",
        terminals: [
          { terminalId: "t7", name: null, title: "", state: "live" },
          { terminalId: "t8", name: null, title: "新建任务", state: "live" },
        ],
      },
      layout: { version: 1, value: { spaces: [{ id: "sp-sigo", tabs: [] }] } },
      coreStatus: { state: "connected", generation: 2, freshness: "fresh", lastSyncedAt: 200 },
      directorySyncedAfterUnknown: true,
    });
    expect(result).toEqual({
      status: "found_in_directory",
      address: "t8",
      title: "新建任务",
    });
  });

  test("仍在重连或尚未收到恢复后新目录快照时保持 checking；恢复并同步新目录后未发现才返回 not_found", () => {
    expect(
      reconcileTerminalCreation(basePending, {
        directoryCore: {
          coreId: "core",
          name: "default",
          terminals: [{ terminalId: "t7", name: null, title: "", state: "live" }],
        },
        layout: { version: 1, value: { spaces: [] } },
        coreStatus: { state: "reconnecting", generation: 1, freshness: "stale", lastSyncedAt: 100 },
        directorySyncedAfterUnknown: false,
      }),
    ).toEqual({ status: "checking" });

    expect(
      reconcileTerminalCreation(basePending, {
        directoryCore: {
          coreId: "core",
          name: "default",
          terminals: [{ terminalId: "t7", name: null, title: "", state: "live" }],
        },
        layout: { version: 1, value: { spaces: [] } },
        coreStatus: { state: "connected", generation: 2, freshness: "fresh", lastSyncedAt: 200 },
        directorySyncedAfterUnknown: true,
      }),
    ).toEqual({ status: "not_found" });
  });

  test("迟到的旧回执拦截：请求序号不匹配、已进入结果未知、或会话代次推进时一律忽略", () => {
    expect(shouldAcceptCreateReceipt(1, 1, 1, 1, false)).toBe(true);
    expect(shouldAcceptCreateReceipt(2, 1, 1, 1, false)).toBe(false);
    expect(shouldAcceptCreateReceipt(1, 1, 1, 1, true)).toBe(false);
    expect(shouldAcceptCreateReceipt(1, 1, 2, 1, false)).toBe(false);
  });
});
