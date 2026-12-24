import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  createTerminalSearch,
  searchStatus,
  type FoundMatches,
  type TerminalSearch,
} from "./terminal-search.ts";

// Keeping the active match is tested in crates/sigo-terminal-input.
let answers: { resolve(found: FoundMatches): void; reject(): void }[];
let search: TerminalSearch;
const run = vi.fn<(query: string, caseSensitive: boolean) => Promise<FoundMatches>>();
const show = vi.fn<(line: number) => void>();
const lines = { all: [] as number[], total: 0, active: 0 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  answers = [];
  Object.assign(lines, { all: [], total: 0, active: 0 });
  run.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        answers.push({ resolve, reject: () => reject(new Error("stopped")) });
      }),
  );
  const step = (by: number) => {
    lines.active = ((lines.active - 1 + by + lines.all.length) % lines.all.length) + 1;
    return lines.all[lines.active - 1];
  };
  search = createTerminalSearch({
    matches: {
      setQuery: () => Object.assign(lines, { all: [], total: 0, active: 0 }),
      found(matches, total) {
        Object.assign(lines, { all: [...matches], total, active: matches.length > 0 ? 1 : 0 });
        return matches[0];
      },
      refreshed: (matches, total) => Object.assign(lines, { all: [...matches], total }),
      next: () => step(1),
      previous: () => step(-1),
      get total() {
        return lines.total;
      },
      get active() {
        return lines.active;
      },
    },
    run,
    show,
    changed: () => undefined,
  });
  search.open();
});

afterEach(() => {
  search.dispose();
  vi.useRealTimers();
});

const answer = async (at: number, ...found: number[]) => {
  answers[at]?.resolve({ total: found.length, matches: Uint32Array.from(found) });
  await vi.advanceTimersByTimeAsync(0);
};
const status = () => searchStatus(search.store.getState());

test("shows the first match, moves between them, and counts them", async () => {
  search.setQuery("error");
  expect(status()).toBe("");
  await answer(0, 40, 50, 60);
  expect(status()).toBe("1 of 3");
  search.next();
  search.previous();
  search.previous();
  expect(show.mock.calls).toEqual([[40], [50], [40], [60]]);
  expect(status()).toBe("3 of 3");
  expect(searchStatus({ ...search.store.getState(), total: 1004, active: 1 })).toBe("1 of 1,004");
});

test("an older answer never replaces the one for the newest text", async () => {
  search.setQuery("e");
  search.setQuery("er");
  await answer(1, 7);
  await answer(0, 1, 2, 3);
  expect(status()).toBe("1 of 1");
  search.toggleCase();
  expect(run).toHaveBeenLastCalledWith("er", true);
  await answer(2);
  expect(status()).toBe("No results");
});

test("says that it searches after a moment, and offers to try again when it stopped", async () => {
  search.setQuery("error");
  await vi.advanceTimersByTimeAsync(299);
  expect(status()).toBe("");
  await vi.advanceTimersByTimeAsync(1);
  expect(status()).toBe("Searching…");
  answers[0]?.reject();
  await vi.advanceTimersByTimeAsync(0);
  expect(status()).toBe("The search stopped");
  search.outputChanged();
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledTimes(1);
  search.retry();
  await answer(1, 5);
  expect(status()).toBe("1 of 1");
});

test("new output updates the count without moving the view", async () => {
  search.setQuery("error");
  await answer(0, 40, 50);
  search.next();
  show.mockClear();
  search.outputChanged();
  search.outputChanged();
  await vi.advanceTimersByTimeAsync(200);
  expect(run).toHaveBeenCalledTimes(2);
  // Output that comes during a search is searched once more.
  search.outputChanged();
  await answer(1, 40, 50, 60);
  expect(status()).toBe("2 of 3");
  await vi.advanceTimersByTimeAsync(200);
  expect(run).toHaveBeenCalledTimes(3);
  expect(show).not.toHaveBeenCalled();
});

test("closing forgets the search and ignores its answer", async () => {
  search.setQuery("error");
  search.close();
  await answer(0, 40);
  expect(search.store.getState()).toMatchObject({ open: false, query: "", total: 0 });
  expect(show).not.toHaveBeenCalled();
  search.outputChanged();
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledTimes(1);
});
