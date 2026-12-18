import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import {
  inboxRowSelected,
  pendingChoice,
  selectedTabFor,
  spaceRowSelected,
  useInboxRowSelected,
  usePendingTabId,
  useSpaceRowSelected,
  type PendingChoice,
} from "./pending-choice.ts";
import {
  WindowSceneContext,
  WindowSceneHandoff,
  type WindowSceneIntent,
  type WindowSceneChoice,
  type WindowSceneTarget,
} from "./window-scene.ts";

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };
const space = { environmentId: "env", coreId: "core", spaceId: "s1" };
const workbench = { kind: "workbench", ...space, tabId: "b" } as const;

function intent(choice?: WindowSceneChoice): WindowSceneIntent {
  return {
    ...(choice && { choice }),
    resolve: () => workbench,
    navigate: () => Promise.resolve(),
  };
}

function opening(choice: WindowSceneChoice | undefined, target?: WindowSceneTarget) {
  return pendingChoice({
    phase: "opening",
    request: {
      intent: intent(choice),
      signal: new AbortController().signal,
      ...(target && { target }),
    },
  });
}

describe("pendingChoice", () => {
  it("只在准备中返回选择", () => {
    const request = { intent: intent(workbench), signal: new AbortController().signal };
    expect(pendingChoice({ phase: "failed", request })).toBeUndefined();
    expect(pendingChoice({ phase: "idle" })).toBeUndefined();
  });

  it("入口没带选择时用解析后的目标；都没有时没有选择", () => {
    expect(opening(undefined, workbench)?.choice).toEqual(workbench);
    expect(opening(undefined)).toBeUndefined();
  });
});

describe("inboxRowSelected", () => {
  const pending: PendingChoice = { choice: { kind: "terminal", reference }, target: undefined };

  it("没有准备中的选择时跟随已提交的场景", () => {
    expect(inboxRowSelected(undefined, reference, true)).toBe(true);
    expect(inboxRowSelected(undefined, reference, false)).toBe(false);
  });

  it("点了终端后只高亮它，旧的当前行让出底色", () => {
    expect(inboxRowSelected(pending, reference, false)).toBe(true);
    expect(inboxRowSelected(pending, { ...reference, terminalId: "t2" }, true)).toBe(false);
  });

  it("点了工作区时 Inbox 不高亮任何行", () => {
    expect(inboxRowSelected({ choice: workbench, target: workbench }, reference, true)).toBe(false);
  });
});

describe("spaceRowSelected", () => {
  it("目标工作区已知时跟随它", () => {
    const pending = { choice: workbench, target: undefined };
    expect(spaceRowSelected(pending, space, false)).toBe(true);
    expect(spaceRowSelected(pending, { ...space, spaceId: "s2" }, true)).toBe(false);
  });

  it("Inbox 解析出窗格后跟随它所在的 Space", () => {
    const pending: PendingChoice = { choice: { kind: "terminal", reference }, target: workbench };
    expect(spaceRowSelected(pending, space, false)).toBe(true);
  });

  it("Inbox 还没解析出 Space 时保持已显示的选择", () => {
    const pending: PendingChoice = { choice: { kind: "terminal", reference }, target: undefined };
    expect(spaceRowSelected(pending, space, true)).toBe(true);
    expect(spaceRowSelected(pending, { ...space, spaceId: "s2" }, false)).toBe(false);
  });

  it("另一台电脑的同名 Space 不算", () => {
    const pending = { choice: workbench, target: undefined };
    expect(spaceRowSelected(pending, { ...space, environmentId: "other" }, false)).toBe(false);
  });
});

describe("selectedTabFor", () => {
  it("同一 Space 内换 Tab 时提前切到目标", () => {
    expect(selectedTabFor({ choice: workbench, target: undefined }, space, "a")).toBe("b");
  });

  it("去别的 Space 或目标没指定 Tab 时保持已提交的 Tab", () => {
    const other = { ...workbench, spaceId: "s2" };
    expect(selectedTabFor({ choice: other, target: undefined }, space, "a")).toBe("a");
    const noTab = { kind: "workbench", ...space } as const;
    expect(selectedTabFor({ choice: noTab, target: undefined }, space, "a")).toBe("a");
    expect(selectedTabFor(undefined, space, "a")).toBe("a");
  });
});

type WindowSceneState = ReturnType<WindowSceneHandoff["snapshot"]>;

describe("按行订阅准备中的选择（SIGO-296）", () => {
  // Scene stub using only subscribe / snapshot: every set replaces the snapshot object, matching the real handoff.
  function scene() {
    const handoff = new WindowSceneHandoff();
    const set = (next: WindowSceneState) => handoff.store.setState({ scene: next });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(WindowSceneContext, { value: handoff }, children);
    return { set, wrapper };
  }

  const request = (choice: WindowSceneChoice) => ({
    intent: intent(choice),
    signal: new AbortController().signal,
  });

  it("场景快照换了但这一行的高亮没变时不重渲染", () => {
    const { set, wrapper } = scene();
    let inboxRenders = 0;
    let spaceRenders = 0;
    let tabRenders = 0;
    const other = { ...reference, address: "t9" };
    const inbox = renderHook(
      () => {
        inboxRenders += 1;
        return useInboxRowSelected(other, false);
      },
      { wrapper },
    );
    const spaceRow = renderHook(
      () => {
        spaceRenders += 1;
        return useSpaceRowSelected({ ...space, spaceId: "s2" }, false);
      },
      { wrapper },
    );
    const tabs = renderHook(
      () => {
        tabRenders += 1;
        return usePendingTabId({ ...space, spaceId: "s3" });
      },
      { wrapper },
    );
    act(() => set({ phase: "opening", request: request(workbench) }));
    act(() => set({ phase: "opening", request: { ...request(workbench), target: workbench } }));
    act(() => set({ phase: "idle" }));
    expect([inboxRenders, spaceRenders, tabRenders]).toEqual([1, 1, 1]);
    expect([inbox.result.current, spaceRow.result.current, tabs.result.current]).toEqual([
      false,
      false,
      undefined,
    ]);
  });

  it("准备中的选择落到这一行时高亮跟过去，结束后回到调用方给的", () => {
    const { set, wrapper } = scene();
    const inbox = renderHook(() => useInboxRowSelected(reference, false), { wrapper });
    const spaceRow = renderHook(() => useSpaceRowSelected(space, false), { wrapper });
    const tabs = renderHook(() => usePendingTabId(space), { wrapper });
    act(() => set({ phase: "opening", request: request({ kind: "terminal", reference }) }));
    expect(inbox.result.current).toBe(true);
    act(() => set({ phase: "opening", request: request(workbench) }));
    expect([inbox.result.current, spaceRow.result.current, tabs.result.current]).toEqual([
      false,
      true,
      "b",
    ]);
    act(() => set({ phase: "idle" }));
    expect([inbox.result.current, spaceRow.result.current, tabs.result.current]).toEqual([
      false,
      false,
      undefined,
    ]);
  });
});
