import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { useSpaceChosen, useTabChosen, useTerminalChosen } from "./use-workbench-selection.ts";
import { WindowSceneContext, type WindowSceneHandoff } from "./window-scene.ts";
import type { WorkbenchChoice } from "./workbench-selection.ts";

// SIGO-296: each row subscribes only to whether it is selected. When selection changes from none to another row, this row's result is unchanged and must not rerender.

function store() {
  let choice: WorkbenchChoice | undefined;
  const listeners = new Set<() => void>();
  const selection = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    choice: () => choice,
  };
  const scene = { selection } as unknown as WindowSceneHandoff;
  const choose = (next: WorkbenchChoice | undefined) => {
    choice = next;
    for (const listener of listeners) listener();
  };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(WindowSceneContext, { value: scene }, children);
  return { choose, wrapper };
}

const space = { environmentId: "env", coreId: "core", spaceId: "s1" };
const elsewhere = { environmentId: "env", coreId: "core", spaceId: "s2", tabId: "t" };

describe("就地呈现的选中态按行订阅", () => {
  it("选择没落到这一行时，结果等于调用方给的，不重渲染", () => {
    const { choose, wrapper } = store();
    const renders = { space: 0, tab: 0, terminal: 0 };
    const spaceRow = renderHook(
      () => {
        renders.space += 1;
        return useSpaceChosen({ ...space, spaceId: "s3" }, false);
      },
      { wrapper },
    );
    const tab = renderHook(
      () => {
        renders.tab += 1;
        return useTabChosen(space, "a", false);
      },
      { wrapper },
    );
    const terminal = renderHook(
      () => {
        renders.terminal += 1;
        return useTerminalChosen({ environmentId: "env", coreId: "core", address: "x" }, false);
      },
      { wrapper },
    );
    act(() => choose({ ...elsewhere, terminal: "y" }));
    act(() => choose({ ...elsewhere, terminal: "z" }));
    expect(renders).toEqual({ space: 1, tab: 1, terminal: 1 });
    expect([spaceRow.result.current, tab.result.current, terminal.result.current]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("选择落到这一行时跟过去", () => {
    const { choose, wrapper } = store();
    const spaceRow = renderHook(() => useSpaceChosen(space, false), { wrapper });
    const tab = renderHook(() => useTabChosen(space, "a", true), { wrapper });
    act(() => choose({ ...space, tabId: "b" }));
    expect([spaceRow.result.current, tab.result.current]).toEqual([true, false]);
  });
});
