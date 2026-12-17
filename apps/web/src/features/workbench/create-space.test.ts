import { LayoutEditRefused, LayoutEditUnconfirmed } from "@sigo/layout/client";
import type { VersionedLayout } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { describe, expect, test } from "vitest";

import {
  creationIdFor,
  createSpaceInLayout,
  firstPaneInSpace,
  newSpaceIntent,
  spaceCreationFailure,
} from "./create-space.ts";
import { focusedTerminalCwd, publishFocusedTerminal } from "./focused-terminal.ts";
import { layoutQuery } from "./layout-api.ts";
import { layoutComputer, settled } from "./testing/layout-computer.ts";
import { createWorkbenchStores } from "./workbench-stores.tsx";

// One-step Space creation (SIGO-197): intent omits name and carries the focused terminal's cwd on the target computer; locates the first pane in the response to focus.

const ID = "0b9f3c1e-2a4d-4e8f-9a6b-1c2d3e4f5a6b";

test("spaceCreationFailure reports definite rejection only on control_denied, otherwise uncertain", () => {
  const denied = new LayoutEditRefused("denied", "control_denied");
  expect(spaceCreationFailure(denied)).toEqual({
    message: "Space was not created: this computer does not allow creating terminals.",
    uncertain: false,
  });
  const uncertain = {
    message: "Could not confirm whether the Space was created. Check the sidebar first.",
    uncertain: true,
  };
  for (const error of [
    new LayoutEditUnconfirmed(new Error("Stream reset.")),
    new LayoutEditRefused("unavailable", "layout_unavailable"),
    new LayoutEditRefused("denied", "owner_only"),
  ])
    expect(spaceCreationFailure(error)).toEqual(uncertain);
  expect(spaceCreationFailure(denied, true)).toEqual(uncertain);
});

test("新建 intent：空名称（自动命名）、登录 shell、只带 cwd，不给 worktree", () => {
  expect(newSpaceIntent(ID, "/repos/herdbeat")).toEqual({
    kind: "create-terminal",
    id: ID,
    placement: { kind: "space", folder: "/repos/herdbeat" },
    run: { kind: "shell" },
    worktree: null,
  });
  // No focused terminal on target computer: omit folder so the environment falls back to home.
  expect(newSpaceIntent(ID, undefined)).toMatchObject({ placement: { kind: "space" } });
  expect(newSpaceIntent(ID, undefined).placement).not.toHaveProperty("folder");
});

test("工作树入口建新工作树：基准检出写进 worktree，建好后在它的目录起 shell（SIGO-199）", () => {
  expect(
    newSpaceIntent(ID, "/repos/sigo", {
      worktree: "/repos/sigo",
      newWorktree: { name: "sigo-3", branch: "feat/sigo-3" },
    }),
  ).toEqual({
    kind: "create-terminal",
    id: ID,
    placement: { kind: "space", folder: "/repos/sigo" },
    run: { kind: "shell" },
    worktree: "/repos/sigo",
    newWorktree: { name: "sigo-3", branch: "feat/sigo-3" },
  });
});

describe("firstPaneInSpace", () => {
  const block = (id: string) => ({ id, type: "block", content: { terminal: `t-${id}` } });
  const snapshot = (spaces: NonNullable<VersionedLayout["value"]>): VersionedLayout => ({
    version: 1,
    value: spaces,
  });

  test("优先用新建算出的窗格，外部客户端先挂载时退回第一个标签的第一个窗格", () => {
    const value = {
      spaces: [
        {
          id: "sp-other",
          tabs: [
            { id: "tb-other", root: { id: "tb-other", type: "row", children: [block("p-x")] } },
          ],
        },
        {
          id: "sp-new",
          tabs: [
            {
              id: "tb-new",
              root: {
                id: "tb-new",
                type: "column",
                children: [block("p-adopted"), block("p-ours")],
              },
            },
          ],
        },
      ],
    };
    expect(firstPaneInSpace(snapshot(value), "sp-new", "p-ours")).toEqual({
      paneId: "p-ours",
      tabId: "tb-new",
    });
    expect(firstPaneInSpace(snapshot(value), "sp-new", "p-missing")).toEqual({
      paneId: "p-adopted",
      tabId: "tb-new",
    });
  });

  test("Space 不在回执里（被外部客户端改名/挪走）时不强行聚焦", () => {
    expect(firstPaneInSpace(snapshot({ spaces: [] }), "sp-new", "p-ours")).toEqual({
      paneId: undefined,
      tabId: undefined,
    });
  });
});

describe("一次手势的 id（SIGO-197 review H4）", () => {
  test("同一次手势重试复用同一个 id，成功后才换新 id", () => {
    const first = creationIdFor(undefined);
    expect(creationIdFor(first)).toBe(first);
    expect(creationIdFor(first)).toBe(first);
    const next = creationIdFor(undefined);
    expect(next).not.toBe(first);
  });

  test("第一次请求超时后重发：同一个 id 的 intent 再次发出，环境按 id 去重", async () => {
    const intents: unknown[] = [];
    const { client, edits } = layoutComputer({
      environmentId: "env-1",
      edit({ intent }) {
        intents.push(intent.value.id);
        if (edits.length === 1) throw new Error("network lost after send");
        return settled({ version: 2, value: { spaces: [] } });
      },
    });
    const queryClient = createTestQueryClient();
    const request = {
      client,
      environmentId: "env-1",
      coreId: "core-1",
      id: creationIdFor(undefined),
      cwd: "/repos/sigo",
    };

    await expect(createSpaceInLayout(queryClient, request)).rejects.toBeInstanceOf(
      LayoutEditUnconfirmed,
    );
    await createSpaceInLayout(queryClient, request);
    expect(intents).toEqual([request.id, request.id]);
    expect(queryClient.getQueryData(layoutQuery(client, "core-1").queryKey)).toEqual({
      version: 2,
      value: { spaces: [] },
    });
  });
});

test("⌘K 在第二个 core 的焦点终端上：coreId 与 cwd 都对（SIGO-197 review H2）", () => {
  const stores = createWorkbenchStores();
  publishFocusedTerminal(stores, {
    environmentId: "env-1",
    coreId: "core-2",
    address: "t9",
    cwd: "/repos/core-b",
  });
  expect(focusedTerminalCwd(stores, "env-1", "core-2")).toBe("/repos/core-b");
  expect(focusedTerminalCwd(stores, "env-1", "core-1")).toBeUndefined();
});
