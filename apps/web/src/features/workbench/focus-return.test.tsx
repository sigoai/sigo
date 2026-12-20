import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";

import { useFocusReturn } from "./focus-return.ts";

// SIGO-195 review A3: the worktree dialog has no DialogTrigger, so the opener must record focus itself and restore it on cancel.

test("打开前记录焦点，取消时还回去", async () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const { result } = renderHook(() => useFocusReturn());

  act(() => result.current.capture());
  // The dialog steals focus.
  (document.activeElement as HTMLElement | null)?.blur();
  expect(document.activeElement).toBe(document.body);

  act(() => result.current.restore());
  await act(async () => new Promise<void>((done) => requestAnimationFrame(() => done())));
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

test("进入新页面时忘记打开方，不再把焦点还回去", async () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const { result } = renderHook(() => useFocusReturn());

  act(() => result.current.capture());
  act(() => result.current.forget());
  opener.blur();
  act(() => result.current.restore());
  await act(async () => new Promise<void>((done) => requestAnimationFrame(() => done())));
  expect(document.activeElement).toBe(document.body);
  opener.remove();
});

test("an opener inside a closed menu trigger still gets focus back (decision 0160)", async () => {
  const row = document.createElement("div");
  row.dataset.state = "closed";
  const opener = document.createElement("button");
  row.append(opener);
  document.body.append(row);
  opener.focus();
  const { result } = renderHook(() => useFocusReturn());

  act(() => result.current.capture());
  opener.blur();
  act(() => result.current.restore());
  await act(async () => new Promise<void>((done) => requestAnimationFrame(() => done())));
  expect(document.activeElement).toBe(opener);
  row.remove();
});
