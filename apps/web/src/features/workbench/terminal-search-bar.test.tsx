import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { TerminalSearchBar } from "./terminal-search-bar.tsx";
import { createTerminalSearch } from "./terminal-search.ts";

afterEach(cleanup);

test("the keyboard searches, moves between matches and returns to the terminal", async () => {
  const next = vi.fn<() => number>(() => 2);
  const previous = vi.fn<() => number>(() => 1);
  const closed = vi.fn<() => void>();
  const search = createTerminalSearch({
    matches: {
      setQuery: () => undefined,
      found: () => 1,
      refreshed: () => undefined,
      next,
      previous,
      total: 3,
      active: 1,
    },
    run: () => Promise.resolve({ total: 3, matches: new Uint32Array(12) }),
    show: () => undefined,
    changed: () => undefined,
  });
  render(<TerminalSearchBar search={search} onClosed={closed} />);
  expect(screen.queryByRole("search")).toBeNull();
  search.open();
  const input = await screen.findByRole("textbox", { name: "Search this terminal" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "error" } });
  expect(await screen.findByText("1 of 3")).toBeTruthy();

  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect([next.mock.calls.length, previous.mock.calls.length]).toEqual([1, 1]);

  fireEvent.keyDown(input, { key: "Escape" });
  expect(closed).toHaveBeenCalledOnce();
  expect(search.store.getState().open).toBe(false);
});
