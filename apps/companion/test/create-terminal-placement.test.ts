import type { LayoutSnapshot, LayoutEdit } from "@sigo/layout/contract";
import { layoutIds } from "@sigo/layout/contract";
import { createTerminal, type CoreDocuments, type TerminalLauncher } from "@sigo/layout/server";
import { expect, test } from "vitest";

import { coreTerminalLauncher } from "../src/workbench.ts";
import { memoryDocuments } from "./memory-documents.ts";

// Layout write on terminal creation (ADR-0008, SIGO-97 review A1/A3): once core run opens a terminal, re-place it against
// the latest document on version conflict; kill it only if placement target disappears, retries exhaust, or write fails (kill ignores request abort).
// Layout documents and core are in-process stubs: this guards orchestration order, not hc wire protocol (see create-terminal.spec.ts for real core).

const ID = "0b9f3c1e-2a4d-4e8f-9a6b-1c2d3e4f5a6b";

function space(id: string, terminal: string) {
  return {
    id,
    name: id,
    folder: "",
    tabs: [
      {
        id: `${id}-tab`,
        root: {
          id: `${id}-tab`,
          type: "row",
          children: [{ id: `${id}-pane`, type: "block", content: { terminal } }],
        },
      },
    ],
  };
}

function fakeLauncher() {
  const killed: string[] = [];
  const launcher: TerminalLauncher = {
    cwd: async () => "/home",
    addWorktree: async () => ({ rejected: "failed" }),
    run: async () => ({ address: "t9", cwd: "/home" }),
    kill: async (address) => {
      killed.push(address);
    },
  };
  return { launcher, killed };
}

function newTab(version: number): LayoutEdit & { intent: { kind: "create-terminal" } } {
  return {
    coreId: "core-1",
    version,
    intent: {
      kind: "create-terminal",
      id: ID,
      placement: { kind: "tab", spaceId: "a" },
      run: { kind: "shell" },
      worktree: null,
    },
  };
}

function newSpace(version: number): LayoutEdit & { intent: { kind: "create-terminal" } } {
  return {
    coreId: "core-1",
    version,
    intent: {
      kind: "create-terminal",
      id: ID,
      placement: { kind: "space" },
      run: { kind: "shell" },
      worktree: null,
    },
  };
}

/** Document after an external client (Herdr App / rodeo) adopts the terminal into layout via the herdr.space tag. */
function adopted(spaceId: string, terminal: string): LayoutSnapshot {
  return {
    spaces: [
      {
        id: spaceId,
        name: "",
        folder: "/work",
        tabs: [
          {
            id: "tb-adopted",
            root: {
              id: "tb-adopted",
              type: "row",
              children: [{ id: "p-adopted", type: "block", content: { terminal } }],
            },
          },
        ],
      },
    ],
  };
}

function terminalsOf(document: LayoutSnapshot): string[] {
  return JSON.stringify(document).match(/"terminal":"[^"]+"/g) ?? [];
}

test("写布局版本冲突、放置目标还在：按最新文档重新放置，别人的改动保留，终端不收回", async () => {
  const layout = memoryDocuments({ spaces: [space("a", "t1")] });
  layout.beforeWrite.push((value) => ({ spaces: [...value.spaces, space("b", "t2")] }));
  const { launcher, killed } = fakeLauncher();

  const result = await createTerminal(layout.documents, launcher, "/bin/sh", newTab(1));

  expect(result).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 3 } });
  expect(killed).toEqual([]);
  const { value, version } = layout.current();
  expect(version).toBe(3);
  expect(value.spaces.map(({ id }) => id)).toEqual(["a", "b"]);
  expect(terminalsOf(value)).toEqual(['"terminal":"t1"', '"terminal":"t9"', '"terminal":"t2"']);
});

test("写布局版本冲突、放置目标已被删：收回刚开的终端，按过期回复", async () => {
  const layout = memoryDocuments({ spaces: [space("a", "t1"), space("b", "t2")] });
  layout.beforeWrite.push((value) => ({ spaces: value.spaces.filter(({ id }) => id !== "a") }));
  const { launcher, killed } = fakeLauncher();

  const result = await createTerminal(layout.documents, launcher, "/bin/sh", newTab(1));

  expect(result).toMatchObject({ kind: "settled", obsolete: true, snapshot: { version: 2 } });
  expect(killed).toEqual(["t9"]);
  expect(terminalsOf(layout.current().value)).toEqual(['"terminal":"t2"']);
});

test("直接拆分遇到源窗格换了终端：收回在旧目录启动的 shell", async () => {
  const layout = memoryDocuments({ spaces: [space("a", "t1")] });
  layout.beforeWrite.push(() => ({ spaces: [space("a", "t2")] }));
  const { launcher, killed } = fakeLauncher();
  const result = await createTerminal(layout.documents, launcher, "/bin/sh", {
    coreId: "core-1",
    version: 1,
    intent: {
      kind: "create-terminal",
      id: ID,
      placement: {
        kind: "split-current-directory",
        spaceId: "a",
        tabId: "a-tab",
        paneId: "a-pane",
        direction: "right",
        terminal: "t1",
      },
      run: { kind: "shell" },
      worktree: null,
    },
  });
  expect(result).toMatchObject({ kind: "settled", obsolete: true, snapshot: { version: 2 } });
  expect(killed).toEqual(["t9"]);
  expect(terminalsOf(layout.current().value)).toEqual(['"terminal":"t2"']);
});

test("一直冲突：有限次重试后收回终端，回复冲突和最新快照", async () => {
  const layout = memoryDocuments({ spaces: [space("a", "t1")] });
  for (let index = 0; index < 10; index++)
    layout.beforeWrite.push((value) => ({ ...value, touched: index }));
  const { launcher, killed } = fakeLauncher();

  const result = await createTerminal(layout.documents, launcher, "/bin/sh", newTab(1));

  expect(result).toMatchObject({ kind: "conflict" });
  expect(killed).toEqual(["t9"]);
  // Three write attempts, each preempted once.
  expect(layout.beforeWrite).toHaveLength(7);
  expect(terminalsOf(layout.current().value)).toEqual(['"terminal":"t1"']);
});

test("冲突期间外部客户端先按 herdr 标签挂进共享布局：不追加第二个 Space、不收回终端（SIGO-197）", async () => {
  const layout = memoryDocuments({ spaces: [space("a", "t1")] });
  const { spaceId } = layoutIds({ id: ID });
  layout.beforeWrite.push((value) => ({
    spaces: [...value.spaces, ...adopted(spaceId, "t9").spaces],
  }));
  const { launcher, killed } = fakeLauncher();

  const result = await createTerminal(layout.documents, launcher, "/bin/sh", newSpace(1));

  expect(result).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 2 } });
  // Terminal is already in the shared layout: do not kill it or write a duplicate Space with the same id.
  expect(killed).toEqual([]);
  const { value } = layout.current();
  expect(value.spaces.filter(({ id }) => id === spaceId)).toHaveLength(1);
  expect(JSON.stringify(value)).toContain('"terminal":"t9"');
});

test("请求已中止时写布局失败：收回仍用独立的 signal 发到 core", async () => {
  const request = new AbortController();
  const kills: { address: string; aborted: boolean }[] = [];
  const launcher = coreTerminalLauncher(
    {
      run: async () => "t9",
      terminal: async () => undefined,
      kill: async (address, signal) => {
        kills.push({ address, aborted: signal.aborted });
        signal.throwIfAborted();
      },
    },
    undefined,
    "core-1",
    request.signal,
    "/home",
  );
  const layout = memoryDocuments({ spaces: [space("a", "t1")] });
  const documents: CoreDocuments = {
    read: layout.documents.read,
    async write() {
      // Device disconnects after run and before layout write: request signal aborts, causing layout write to fail.
      request.abort();
      throw new Error("aborted");
    },
  };

  await expect(createTerminal(documents, launcher, "/bin/sh", newTab(1))).rejects.toThrow(
    "aborted",
  );
  expect(kills).toEqual([{ address: "t9", aborted: false }]);
});
