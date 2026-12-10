import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RepositoryProjector } from "@sigo/environment/server";
import type { LayoutEdit, LayoutIntent } from "@sigo/layout/contract";
import { layoutEditSchema, layoutIds } from "@sigo/layout/contract";
import { createTerminal, type CoreDocuments, type TerminalLauncher } from "@sigo/layout/server";
import { describe, expect, test } from "vitest";

import { coreTerminalLauncher } from "../src/workbench.ts";
import { memoryDocuments } from "./memory-documents.ts";

// Layout server for terminal creation (ADR-0008, SIGO-111): create-terminal starts the terminal first and writes the layout afterward, killing the terminal if layout write fails;
// worktree identifiers only match worktrees in the Space's repository projection. Documents use an in-memory doc.set stub; cwd, process, labels,
// and login shell PATH of the created terminal are verified against a real core in tooling/tests/create-terminal.spec.ts.

const SHELL = "/bin/zsh";

const seed = {
  spaces: [
    {
      id: "sp-a",
      name: "sigo",
      folder: "",
      tabs: [
        {
          id: "tb-1",
          name: "收尾",
          root: {
            id: "tb-1",
            type: "row",
            children: [{ id: "p-1", type: "block", content: { terminal: "t7" } }],
          },
        },
      ],
    },
  ],
  futureLayout: { keep: true },
};

type CreateEdit = LayoutEdit & { intent: Extract<LayoutIntent, { kind: "create-terminal" }> };

function create(
  version: number,
  intent: Omit<CreateEdit["intent"], "kind" | "id"> & { id?: string },
) {
  // Parse through the wire schema, matching the request body received by the environment.
  const edit = layoutEditSchema.parse({
    coreId: "core",
    version,
    intent: { kind: "create-terminal", id: crypto.randomUUID(), ...intent },
  });
  if (edit.intent.kind !== "create-terminal") throw new Error("not create-terminal");
  return { ...edit, intent: edit.intent };
}

/** Record launched and killed terminals; cwd defaults to /work (worktree resolution is tested by the repository test below). */
function fakeLauncher(cwd: (worktree: string | null) => string | undefined = () => "/work") {
  const runs: { argv: string[]; cwd: string | null; labels: Record<string, string> }[] = [];
  const kills: string[] = [];
  const launcher: TerminalLauncher = {
    cwd: async (_space, worktree) => cwd(worktree),
    addWorktree: async () => ({ rejected: "failed" }),
    run: async (request) => {
      runs.push(request);
      return { address: `t${100 + runs.length}`, cwd: request.cwd ?? "/work" };
    },
    kill: async (address) => {
      kills.push(address);
    },
  };
  return { launcher, runs, kills };
}

// Access unknown fields by path in assertions.
type Loose = any;

describe("create-terminal 接布局文档", () => {
  const setup = () => {
    const layout = memoryDocuments(seed);
    return { ...layout, document: (): Loose => layout.current() };
  };

  test("直接拆分沿用源终端前台目录，目录失效时从目标机主目录启动", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-split-"));
    try {
      const subdirectory = join(root, "subdirectory");
      mkdirSync(subdirectory);
      const runs: { argv: readonly string[]; cwd: string | null }[] = [];
      const launcher = coreTerminalLauncher(
        {
          terminal: async (address) =>
            address === "t7" ? { cwd: root, foreground: { cwd: subdirectory } } : undefined,
          run: async ({ argv, cwd }) => {
            runs.push({ argv, cwd });
            return `t${100 + runs.length}`;
          },
          kill: async () => {},
        },
        undefined,
        "core",
        AbortSignal.timeout(10_000),
        root,
      );
      const { documents } = setup();
      const placement = {
        kind: "split-current-directory",
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: "p-1",
        direction: "right",
        terminal: "t7",
      } as const;
      await createTerminal(
        documents,
        launcher,
        SHELL,
        create(1, {
          placement,
          run: { kind: "shell" },
          worktree: null,
        }),
      );
      rmSync(subdirectory, { recursive: true });
      await createTerminal(
        documents,
        launcher,
        SHELL,
        create(2, {
          placement,
          run: { kind: "shell" },
          worktree: null,
        }),
      );
      expect(runs).toEqual([
        { argv: [SHELL, "-l"], cwd: subdirectory },
        { argv: [SHELL, "-l"], cwd: root },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("机器目标直接拆分时由远端 core 选择 shell 和主目录", async () => {
    const runs: { argv: readonly string[]; cwd: string | null }[] = [];
    const launcher = coreTerminalLauncher(
      {
        machine: {
          id: "remote-core",
          name: "remote",
          state: "connected",
          sourceCoreId: "core",
          since_ms: null,
          why: null,
          host: null,
          version: null,
          exec: async ({ argv }) => {
            expect(argv).toEqual(["printenv", "HOME"]);
            return {
              code: 0,
              timedOut: false,
              truncated: false,
              stdout: Buffer.from("/home/remote\n"),
              stderr: Buffer.alloc(0),
            };
          },
        },
        terminal: async () => undefined,
        run: async ({ argv, cwd }) => {
          runs.push({ argv, cwd });
          return "t101";
        },
        kill: async () => {},
      },
      undefined,
      "remote-core",
      AbortSignal.timeout(10_000),
      "/local/home",
    );
    const { documents } = setup();
    await createTerminal(
      documents,
      launcher,
      SHELL,
      create(1, {
        placement: {
          kind: "split-current-directory",
          spaceId: "sp-a",
          tabId: "tb-1",
          paneId: "p-1",
          terminal: "t7",
          direction: "right",
        },
        run: { kind: "shell" },
        worktree: null,
      }),
    );
    expect(runs).toEqual([{ argv: [], cwd: "/home/remote" }]);
  });

  test("direct new tab inherits focused terminal cwd, falls back to space checkout or folder, then home", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-direct-tab-"));
    const projector = new RepositoryProjector();
    try {
      const repo = realpathSync(mkdirSync(join(root, "repo"), { recursive: true })!);
      const sub = join(repo, "packages", "web");
      mkdirSync(sub, { recursive: true });
      const home = join(root, "home");
      mkdirSync(home);
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@sigo.sh"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Sigo Test"], { cwd: repo });
      execFileSync("git", ["commit", "--allow-empty", "-q", "-m", "init"], { cwd: repo });

      let terminalReply: { cwd?: string; foreground?: { cwd?: string } } | undefined = {
        cwd: repo,
        foreground: { cwd: sub },
      };
      const runs: { argv: readonly string[]; cwd: string | null }[] = [];
      const repositories = {
        projectorFor: () => projector,
        cwds: () => new Map([["t7", repo]]),
      };
      const launcher = coreTerminalLauncher(
        {
          terminal: async (address) => (address === "t7" ? terminalReply : undefined),
          run: async ({ argv, cwd }) => {
            runs.push({ argv, cwd });
            return `t${100 + runs.length}`;
          },
          kill: async () => {},
        },
        repositories,
        "core",
        AbortSignal.timeout(10_000),
        home,
      );

      const layout = memoryDocuments({
        spaces: [
          {
            id: "sp-a",
            name: "sigo",
            folder: repo,
            tabs: [
              {
                id: "tb-1",
                root: {
                  id: "tb-1",
                  type: "row",
                  children: [{ id: "p-1", type: "block", content: { terminal: "t7" } }],
                },
              },
            ],
          },
        ],
      });

      const first = create(1, {
        placement: { kind: "tab-current-directory", spaceId: "sp-a", terminal: "t7" },
        run: { kind: "shell" },
        worktree: null,
      });
      const firstResult = await createTerminal(layout.documents, launcher, SHELL, first);
      expect(firstResult).toMatchObject({ kind: "settled", obsolete: false });

      // Focused terminal cwd unavailable -> falls back to the Space's repository checkout.
      terminalReply = undefined;
      await createTerminal(
        layout.documents,
        launcher,
        SHELL,
        create(2, {
          placement: { kind: "tab-current-directory", spaceId: "sp-a", terminal: "t7" },
          run: { kind: "shell" },
          worktree: null,
        }),
      );

      // Non-repo Space with missing folder and no focused terminal -> falls back to home.
      const nonRepo = memoryDocuments({
        spaces: [
          {
            id: "sp-b",
            name: "plain",
            folder: join(root, "deleted"),
            tabs: [
              {
                id: "tb-2",
                root: {
                  id: "tb-2",
                  type: "row",
                  children: [{ id: "p-2", type: "block", content: { terminal: "t8" } }],
                },
              },
            ],
          },
        ],
      });
      await createTerminal(
        nonRepo.documents,
        launcher,
        SHELL,
        create(1, {
          placement: { kind: "tab-current-directory", spaceId: "sp-b", terminal: null },
          run: { kind: "shell" },
          worktree: null,
        }),
      );

      expect(runs).toEqual([
        { argv: [SHELL, "-l"], cwd: sub },
        { argv: [SHELL, "-l"], cwd: repo },
        { argv: [SHELL, "-l"], cwd: home },
      ]);
      const tabs = (layout.current().value as Loose).spaces[0].tabs;
      expect(tabs.map(({ id }: { id: string }) => id)).toEqual([
        "tb-1",
        layoutIds(first.intent).tabId,
        expect.any(String),
      ]);
      expect(tabs[1].name).toBeUndefined();
    } finally {
      projector.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("direct new tab rejects worktree and uses target login shell on machine target", async () => {
    const runs: { argv: readonly string[]; cwd: string | null }[] = [];
    const launcher = coreTerminalLauncher(
      {
        machine: {
          id: "remote-core",
          name: "remote",
          state: "connected",
          sourceCoreId: "core",
          since_ms: null,
          why: null,
          host: null,
          version: null,
          exec: async ({ argv }) => {
            expect(argv).toEqual(["printenv", "HOME"]);
            return {
              code: 0,
              timedOut: false,
              truncated: false,
              stdout: Buffer.from("/home/remote\n"),
              stderr: Buffer.alloc(0),
            };
          },
        },
        terminal: async () => undefined,
        run: async ({ argv, cwd }) => {
          runs.push({ argv, cwd });
          return "t101";
        },
        kill: async () => {},
      },
      undefined,
      "remote-core",
      AbortSignal.timeout(10_000),
      "/local/home",
    );
    const { documents } = setup();
    const rejected = await createTerminal(
      documents,
      launcher,
      SHELL,
      create(1, {
        placement: { kind: "tab-current-directory", spaceId: "sp-a", terminal: "t7" },
        run: { kind: "shell" },
        worktree: "/repo",
      }),
    );
    expect(rejected).toEqual({ kind: "rejected", reason: "worktree" });

    await createTerminal(
      documents,
      launcher,
      SHELL,
      create(1, {
        placement: { kind: "tab-current-directory", spaceId: "sp-a", terminal: "t7" },
        run: { kind: "shell" },
        worktree: null,
      }),
    );
    expect(runs).toEqual([{ argv: [], cwd: "/home/remote" }]);
  });

  test("direct new tab returns adopted tab and pane ids when external client mounts first", async () => {
    const layout = memoryDocuments(seed);
    layout.beforeWrite.push((value) => ({
      ...value,
      spaces: value.spaces.map((space) =>
        space.id === "sp-a"
          ? {
              ...space,
              tabs: [
                ...space.tabs,
                {
                  id: "tb-adopted",
                  root: {
                    id: "tb-adopted",
                    type: "row",
                    children: [{ id: "p-adopted", type: "block", content: { terminal: "t101" } }],
                  },
                },
              ],
            }
          : space,
      ),
    }));
    const { launcher, kills } = fakeLauncher(() => "/home");
    const result = await createTerminal(
      layout.documents,
      launcher,
      SHELL,
      create(1, {
        placement: { kind: "tab-current-directory", spaceId: "sp-a", terminal: "t7" },
        run: { kind: "shell" },
        worktree: null,
      }),
    );
    expect(result).toMatchObject({
      kind: "settled",
      obsolete: false,
      createdTabId: "tb-adopted",
      createdPaneId: "p-adopted",
    });
    expect(kills).toEqual([]);
  });

  test("an agent from the create menu stays one command with the launcher's args and labels", async () => {
    const { launcher, runs } = fakeLauncher();
    const args = ["-c", `hooks.SessionStart=[{hooks=[{command="cat > '/r x.json'"}]}]`];
    launcher.agentLaunch = async (preset) =>
      preset === "codex" ? { args, labels: { "sigo.codex-chat": "token" } } : undefined;
    const { documents } = setup();
    const edit = create(1, {
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "agent-preset", preset: "codex" },
      worktree: "/repo",
    });
    await createTerminal(documents, launcher, SHELL, edit);
    expect(runs[0]?.labels).toMatchObject({ "herdr.space": "sp-a", "sigo.codex-chat": "token" });
    // The login shell reads the command; a shell parsing it back must get the args exactly.
    const command = runs[0]?.argv.at(-1) ?? "";
    expect(command).toMatch(/^codex .* <&3 >&4 2>&5 3<&- 4>&- 5>&-$/);
    const parsed = execFileSync("/bin/sh", [
      "-c",
      command.replace(/^codex/, "printf '%s\\0'").replace(/ <&3.*$/, ""),
    ]).toString();
    expect(parsed.split("\0").slice(0, -1)).toEqual(args);
  });

  test("the Chat bridge runs instead of the agent, as one command a shell parses back exactly", async () => {
    const { launcher, runs } = fakeLauncher();
    const program = [
      "env",
      "ELECTRON_RUN_AS_NODE=1",
      "/Applications/Sigo.app/Contents/MacOS/Sigo",
      "/a b/chat-bridge.js",
    ];
    launcher.agentLaunch = async (preset) =>
      preset === "antigravity"
        ? { program: [...program, "agy"], args: [], labels: { "sigo.chat-bridge": "agy" } }
        : undefined;
    const { documents } = setup();
    const edit = create(1, {
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "agent-preset", preset: "antigravity" },
      worktree: "/repo",
    });
    await createTerminal(documents, launcher, SHELL, edit);
    expect(runs[0]?.labels).toMatchObject({ "sigo.chat-bridge": "agy" });
    const command = runs[0]?.argv.at(-1) ?? "";
    expect(command).not.toMatch(/^agy/);
    const parsed = execFileSync("/bin/sh", [
      "-c",
      `printf '%s\\0' ${command.replace(/ <&3.*$/, "")}`,
    ]).toString();
    expect(parsed.split("\0").slice(0, -1)).toEqual([...program, "agy"]);
  });

  test("新标签：登录 shell 包住命令，labels 带 Space 和任务名，标签名和窗格标题是任务名", async () => {
    const { launcher, runs, kills } = fakeLauncher();
    const { documents, document } = setup();
    const edit = create(1, {
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "command", command: "claude --model opus" },
      worktree: "/repo",
      name: "SIGO-23 实现",
    });
    const result = await createTerminal(documents, launcher, SHELL, edit);
    expect(result).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 2 } });
    expect(runs).toEqual([
      {
        argv: ["/bin/zsh", "-l", "-c", "claude --model opus"],
        cwd: "/work",
        labels: {
          "herdr.space": "sp-a",
          "herdr.tab": layoutIds(edit.intent).tabId,
          "herdr.seen": "0",
          "sigo.name": "SIGO-23 实现",
        },
      },
    ]);
    expect(kills).toEqual([]);
    const { tabId, paneId } = layoutIds(edit.intent);
    const { value } = document();
    expect(value.futureLayout).toEqual({ keep: true });
    expect(value.spaces[0].tabs.map(({ id }: { id: string }) => id)).toEqual(["tb-1", tabId]);
    expect(value.spaces[0].tabs[1]).toMatchObject({
      name: "SIGO-23 实现",
      root: {
        children: [
          { id: paneId, type: "block", title: "SIGO-23 实现", content: { terminal: "t101" } },
        ],
      },
    });
  });

  test("拆分：向右放进 row、向下放进 column；只开 shell 时不带 -c", async () => {
    const { launcher, runs } = fakeLauncher();
    const { documents, document } = setup();
    const right = create(1, {
      placement: {
        kind: "split",
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: "p-1",
        direction: "right",
      },
      run: { kind: "shell" },
      worktree: null,
    });
    await createTerminal(documents, launcher, SHELL, right);
    const down = create(2, {
      placement: {
        kind: "split",
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: layoutIds(right.intent).paneId,
        direction: "down",
      },
      run: { kind: "command", command: "codex" },
      worktree: null,
    });
    await createTerminal(documents, launcher, SHELL, down);
    expect(runs.map(({ argv }) => argv)).toEqual([
      ["/bin/zsh", "-l"],
      ["/bin/zsh", "-l", "-c", "codex"],
    ]);
    const { value } = document();
    const tabRoot = value.spaces[0].tabs[0].root;
    expect(tabRoot.children[0]).toMatchObject({
      id: layoutIds(right.intent).groupId,
      type: "row",
      children: [
        { id: "p-1" },
        {
          id: layoutIds(down.intent).groupId,
          type: "column",
          children: [
            { id: layoutIds(right.intent).paneId, content: { terminal: "t101" } },
            { id: layoutIds(down.intent).paneId, content: { terminal: "t102" } },
          ],
        },
      ],
    });
  });

  test("新 Space：开在主目录，labels 写新 Space 的 id", async () => {
    const { launcher, runs } = fakeLauncher((worktree) =>
      worktree === null ? "/home" : undefined,
    );
    const { documents, document } = setup();
    const edit = create(1, {
      placement: { kind: "space", name: "排查" },
      run: { kind: "shell" },
      worktree: null,
    });
    await createTerminal(documents, launcher, SHELL, edit);
    const { spaceId, paneId } = layoutIds(edit.intent);
    expect(runs).toEqual([
      {
        argv: ["/bin/zsh", "-l"],
        cwd: "/home",
        targetLoginShell: true,
        labels: {
          "herdr.space": spaceId,
          "herdr.tab": layoutIds(edit.intent).tabId,
          "herdr.seen": "0",
        },
      },
    ]);
    const { value } = document();
    expect(value.spaces[1]).toMatchObject({
      id: spaceId,
      name: "排查",
      tabs: [{ root: { children: [{ id: paneId, content: { terminal: "t101" } }] } }],
    });
  });

  // Conflict replay, missing target, and retry exhaustion are covered in create-terminal-placement.test.ts.
  test("新 Space 带 folder（SIGO-197）：用客户端给的实际 cwd，写进 folder；名称留空按目录自动命名", async () => {
    const runs: { cwd: string | null }[] = [];
    const launcher: TerminalLauncher = {
      cwd: async () => "/home",
      folder: async (path) => (path === "/repo/feature" ? path : undefined),
      addWorktree: async () => ({ rejected: "failed" }),
      run: async (request) => {
        runs.push({ cwd: request.cwd });
        return { address: "t42", cwd: request.cwd ?? "/home" };
      },
      kill: async () => {},
    };
    const { documents, document } = setup();
    const edit = create(1, {
      placement: { kind: "space", folder: "/repo/feature" },
      run: { kind: "shell" },
      worktree: null,
    });
    await createTerminal(documents, launcher, SHELL, edit);
    expect(runs).toEqual([{ cwd: "/repo/feature" }]);
    const { spaceId } = layoutIds(edit.intent);
    const space = document().value.spaces.find(({ id }: { id: string }) => id === spaceId);
    expect(space).toMatchObject({ id: spaceId, folder: "/repo/feature" });
    expect(space.name).toBeUndefined();
  });

  test("新 Space 的 folder 在目标机上不可用：退回主目录，folder 写实际启动目录", async () => {
    const runs: { cwd: string | null }[] = [];
    const launcher: TerminalLauncher = {
      cwd: async () => "/home",
      folder: async () => undefined,
      addWorktree: async () => ({ rejected: "failed" }),
      run: async (request) => {
        runs.push({ cwd: request.cwd });
        return { address: "t43", cwd: request.cwd ?? "/home" };
      },
      kill: async () => {},
    };
    const { documents, document } = setup();
    const edit = create(1, {
      placement: { kind: "space", folder: "/gone" },
      run: { kind: "shell" },
      worktree: null,
    });
    await createTerminal(documents, launcher, SHELL, edit);
    expect(runs).toEqual([{ cwd: "/home" }]);
    const { spaceId } = layoutIds(edit.intent);
    expect(document().value.spaces.find(({ id }: { id: string }) => id === spaceId)).toMatchObject({
      folder: "/home",
    });
  });

  test("启动失败：错误抛给调用方，布局不变（没有可收回的终端）", async () => {
    const killed: string[] = [];
    const launcher: TerminalLauncher = {
      cwd: async () => "/home",
      addWorktree: async () => ({ rejected: "failed" }),
      run: async () => {
        throw new Error("spawn failed");
      },
      kill: async (address) => {
        killed.push(address);
      },
    };
    const { documents, current } = setup();
    await expect(
      createTerminal(
        documents,
        launcher,
        SHELL,
        create(1, {
          placement: { kind: "space" },
          run: { kind: "shell" },
          worktree: null,
        }),
      ),
    ).rejects.toThrow("spawn failed");
    expect(killed).toEqual([]);
    expect(current()).toEqual({ version: 1, value: seed });
  });

  test("core 写文档直接出错：收回刚开的终端，错误照常抛给调用方，布局不变", async () => {
    const { launcher, kills } = fakeLauncher();
    const { documents, current } = setup();
    const broken: CoreDocuments = {
      read: documents.read,
      write: async () => {
        throw new Error("core went away");
      },
    };
    await expect(
      createTerminal(
        broken,
        launcher,
        SHELL,
        create(1, {
          placement: { kind: "space", name: "新的" },
          run: { kind: "shell" },
          worktree: null,
        }),
      ),
    ).rejects.toThrow("core went away");
    expect(kills).toEqual(["t101"]);
    expect(current()).toEqual({ version: 1, value: seed });
  });

  test("版本过期、目标不在、工作树被拒时不开终端；同一个 id 重发不再开第二个", async () => {
    const { launcher, runs } = fakeLauncher((worktree) =>
      worktree === "/repo" ? "/repo" : undefined,
    );
    const { documents, document } = setup();
    const tab = { placement: { kind: "tab", spaceId: "sp-a" }, run: { kind: "shell" } } as const;

    expect(
      await createTerminal(documents, launcher, SHELL, create(0, { ...tab, worktree: "/repo" })),
    ).toMatchObject({
      kind: "conflict",
      snapshot: { version: 1 },
    });
    expect(
      await createTerminal(
        documents,
        launcher,
        SHELL,
        create(1, { ...tab, placement: { kind: "tab", spaceId: "gone" }, worktree: "/repo" }),
      ),
    ).toMatchObject({ kind: "settled", obsolete: true });
    expect(
      await createTerminal(
        documents,
        launcher,
        SHELL,
        create(1, {
          placement: {
            kind: "split",
            spaceId: "sp-a",
            tabId: "tb-1",
            paneId: "gone",
            direction: "right",
          },
          run: { kind: "shell" },
          worktree: "/repo",
        }),
      ),
    ).toMatchObject({ kind: "settled", obsolete: true });
    expect(
      await createTerminal(
        documents,
        launcher,
        SHELL,
        create(1, { ...tab, worktree: "/elsewhere" }),
      ),
    ).toEqual({
      kind: "rejected",
      reason: "worktree",
    });
    expect(runs).toEqual([]);
    expect(document()).toMatchObject({ version: 1 });

    const once = create(1, { ...tab, worktree: "/repo" });
    await createTerminal(documents, launcher, SHELL, once);
    expect(await createTerminal(documents, launcher, SHELL, { ...once, version: 2 })).toMatchObject(
      {
        kind: "settled",
        obsolete: false,
        snapshot: { version: 2 },
      },
    );
    expect(runs).toHaveLength(1);
  });
});

test("工作树标识只认 Space 所在仓库的工作树；没有仓库的 Space 只接受 null（主目录）", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hb-worktree-")));
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { env, cwd, stdio: "pipe" });
  const repo = join(root, "sigo");
  const linked = join(root, "sigo.worktrees", "feat");
  const other = join(root, "other");
  const plain = join(root, "plain");
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "worktree", "add", "-q", "-b", "feat", linked);
  git(root, "init", "-q", "-b", "main", other);
  git(other, "commit", "-q", "--allow-empty", "-m", "first");
  mkdirSync(plain);
  const projector = new RepositoryProjector();
  const cwds = new Map([
    ["t1", repo],
    ["t2", plain],
  ]);
  const space = (id: string, terminal: string) => ({
    id,
    tabs: [
      {
        id: `tb-${id}`,
        root: {
          id: `tb-${id}`,
          type: "row",
          children: [{ id: `p-${id}`, type: "block", content: { terminal } }],
        },
      },
    ],
  });
  const runs: string[] = [];
  const core = {
    run: async ({ cwd }: { cwd: string | null }) => {
      runs.push(cwd ?? "");
      return "t9";
    },
    terminal: async () => undefined,
    kill: async () => {},
  };
  try {
    const launcher = coreTerminalLauncher(
      core,
      { projectorFor: () => projector, cwds: () => cwds },
      "core",
      AbortSignal.timeout(10_000),
      "/home/u",
    );
    const inRepo = space("sp-repo", "t1");
    const noRepo = space("sp-plain", "t2");
    expect(await launcher.cwd(inRepo, repo)).toBe(repo);
    expect(await launcher.cwd(inRepo, linked)).toBe(linked);
    // Worktrees of other repos, arbitrary directories, paths with .., and null do not belong to this Space.
    expect(await launcher.cwd(inRepo, other)).toBeUndefined();
    expect(await launcher.cwd(inRepo, "/etc")).toBeUndefined();
    expect(await launcher.cwd(inRepo, `${linked}/../../other`)).toBeUndefined();
    expect(await launcher.cwd(inRepo, null)).toBeUndefined();
    expect(await launcher.cwd(noRepo, null)).toBe("/home/u");
    expect(await launcher.cwd(noRepo, repo)).toBeUndefined();
    expect(await launcher.cwd(undefined, null)).toBe("/home/u");

    // Via createTerminal: when the identifier is rejected, the whole request is rejected without launching a terminal.
    const documents: CoreDocuments = {
      read: async () => ({ version: 1, value: { spaces: [inRepo] } }),
      write: async () => {
        throw new Error("must not write");
      },
    };
    const edit = create(1, {
      placement: { kind: "tab", spaceId: "sp-repo" },
      run: { kind: "shell" },
      worktree: other,
    });
    expect(await createTerminal(documents, launcher, SHELL, edit)).toEqual({
      kind: "rejected",
      reason: "worktree",
    });
    expect(runs).toEqual([]);
  } finally {
    projector.close();
    rmSync(root, { recursive: true, force: true });
  }
});
