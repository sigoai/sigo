import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { PresizePlanner } from "./pane-presize.ts";

// Presizing (SIGO-299, aligned with herdr-app's fit_hidden_tabs): background terminal PTYs are resized
// to match layout only after pane grids remain unchanged for ~1 s; unchanged sizes are not resent;
// prioritized by current tab, then current Space, then the rest, in concurrent batches.

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const schedule = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

function planner(rank: (key: string) => number = () => 0, batch = 8) {
  const runs: string[] = [];
  const pending = new Map<string, () => void>();
  const plan = new PresizePlanner({ schedule, rank, batch });
  const run =
    (key: string, hold = false) =>
    (grid: { cols: number; rows: number }) => {
      runs.push(`${key} ${grid.cols}x${grid.rows}`);
      if (hold) return new Promise<void>((resolve) => pending.set(key, resolve));
      return undefined;
    };
  return { plan, runs, run, settle: (key: string) => pending.get(key)?.() };
}

test("几何稳定 1 s 后才预定；期间行列还在变就重新计时，只按最后的尺寸发一次", () => {
  const { plan, runs, run } = planner();
  plan.note("a", { cols: 80, rows: 24 }, run("a"));
  vi.advanceTimersByTime(600);
  plan.note("a", { cols: 90, rows: 24 }, run("a"));
  vi.advanceTimersByTime(999);
  expect(runs).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(runs).toEqual(["a 90x24"]);
});

test("尺寸没变的不重发：重排给出同样的行列不再计时，也不再预定", () => {
  const { plan, runs, run } = planner();
  plan.note("a", { cols: 80, rows: 24 }, run("a"));
  vi.advanceTimersByTime(1000);
  plan.note("a", { cols: 80, rows: 24 }, run("a"));
  vi.advanceTimersByTime(5000);
  expect(runs).toEqual(["a 80x24"]);
  // Changed again before settling back to the previously sent size: only true changes are sent.
  plan.note("a", { cols: 70, rows: 24 }, run("a"));
  plan.note("a", { cols: 80, rows: 24 }, run("a"));
  vi.advanceTimersByTime(5000);
  expect(runs).toEqual(["a 80x24"]);
});

test("撤掉的窗格不再预定；重新登记的窗格按新窗格对待", () => {
  const { plan, runs, run } = planner();
  plan.note("a", { cols: 80, rows: 24 }, run("a"));
  plan.forget("a");
  vi.advanceTimersByTime(1000);
  expect(runs).toEqual([]);
  plan.note("b", { cols: 80, rows: 24 }, run("b"));
  vi.advanceTimersByTime(1000);
  plan.forget("b");
  plan.note("b", { cols: 80, rows: 24 }, run("b"));
  vi.advanceTimersByTime(1000);
  expect(runs).toEqual(["b 80x24", "b 80x24"]);
});

test("先当前标签、再当前 Space、再其余；每批并发，一批都回了再发下一批", async () => {
  const ranks: Record<string, number> = { other: 2, space: 1, current: 0, space2: 1 };
  const { plan, runs, run, settle } = planner((key) => ranks[key] ?? 3, 2);
  for (const key of ["other", "space", "current", "space2"])
    plan.note(key, { cols: 80, rows: 24 }, run(key, true));
  vi.advanceTimersByTime(1000);
  expect(runs).toEqual(["current 80x24", "space 80x24"]);
  settle("current");
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toHaveLength(2);
  settle("space");
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toEqual(["current 80x24", "space 80x24", "space2 80x24", "other 80x24"]);
});

test("一批还没回时几何又变了：剩下的不按旧尺寸发，稳定后按新尺寸重排一轮", async () => {
  const { plan, runs, run, settle } = planner((key) => (key === "a" ? 0 : 1), 1);
  plan.note("a", { cols: 80, rows: 24 }, run("a", true));
  plan.note("b", { cols: 80, rows: 24 }, run("b", true));
  vi.advanceTimersByTime(1000);
  expect(runs).toEqual(["a 80x24"]);
  plan.note("a", { cols: 60, rows: 24 }, run("a", true));
  plan.note("b", { cols: 60, rows: 24 }, run("b", true));
  settle("a");
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toEqual(["a 80x24"]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(runs).toEqual(["a 80x24", "a 60x24"]);
  settle("a");
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toEqual(["a 80x24", "a 60x24", "b 60x24"]);
});

test("工作台藏起来（单终端页下面常挂的那层）时不预定：藏起时的布局不是这台设备看到的布局；露出后按新行列预定", () => {
  const { plan, runs, run } = planner();
  plan.note("a", { cols: 80, rows: 24 }, run("a"));
  plan.setActive(false);
  vi.advanceTimersByTime(5000);
  plan.note("a", { cols: 54, rows: 10 }, run("a"));
  vi.advanceTimersByTime(5000);
  expect(runs).toEqual([]);
  plan.setActive(true);
  plan.note("a", { cols: 100, rows: 39 }, run("a"));
  vi.advanceTimersByTime(1000);
  expect(runs).toEqual(["a 100x39"]);
});
