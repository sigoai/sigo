import { afterEach, describe, expect, test } from "vitest";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import type { TerminalSearchOutcome, TerminalSearchState } from "./view-api.ts";

// SIGO-192: scrollback search is executed by the host (same-thread libghostty-vt search in tests), and result highlighting is handled by the renderer.
// Writing 30 lines (line-00..line-29) into a 5-row terminal puts line-00..line-24 into scrollback (25 rows), leaving line-25..29 on screen.

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

async function filled() {
  const m = await mountForTest({ cols: 20, rows: 5, withSearch: true });
  mounted = m;
  await m.write(
    Array.from({ length: 30 }, (_, index) => `line-${String(index).padStart(2, "0")}`).join("\r\n"),
  );
  await nextFrame();
  return m;
}

describe("回看搜索", () => {
  test("搜到历史与屏幕里的匹配：当前项是最新的，在屏幕上就不滚，视口里的匹配交给渲染器高亮", async () => {
    const m = await filled();
    const state = await m.view.search("LINE-2");
    // line-20..29: ASCII case-insensitive.
    expect(state).toMatchObject({
      query: "LINE-2",
      total: 10,
      index: 0,
      range: { start: 0, end: 10 },
    });
    expect(m.view.getScroll().offset).toBe(0);
    await nextFrame();
    // Screen shows line-25..29 (viewport rows 0..4), all matching; active match line-29 is on row 4.
    const matches = m.renderer.layer?.matches;
    expect(matches && [...matches.spans]).toEqual([
      4, 0, 4, 5, 3, 0, 3, 5, 2, 0, 2, 5, 1, 0, 1, 5, 0, 0, 0, 5,
    ]);
    expect(matches?.active).toBe(0);
  });

  test("换到历史里的匹配时滚过去，放在视口中间；首尾循环", async () => {
    const m = await filled();
    await m.view.search("line-02");
    // Single match at history row 2: centering it in the viewport (row 2) requires scrolling back 25 rows, reaching the top of history.
    expect(m.view.getScroll().offset).toBe(25);
    await nextFrame();
    expect(m.renderer.layer?.matches).toEqual({ spans: Uint32Array.of(2, 0, 2, 6), active: 0 });

    // History row 10: scrolling back 17 rows places row 8 at viewport top, so it lands on viewport row 2.
    await m.view.search("line-10");
    expect(m.view.getScroll().offset).toBe(17);

    await m.view.search("line-1");
    const forward = m.view.searchStep(1);
    expect(forward).toMatchObject({ query: "line-1", total: 10, index: 1 });
    expect(m.view.searchStep(-1).index).toBe(0);
    expect(m.view.searchStep(-1).index).toBe(9);
  });

  test("结束搜索撤掉高亮", async () => {
    const m = await filled();
    const events: number[] = [];
    m.view.on("search", (state) => events.push(state.total));
    await m.view.search("line-29");
    m.view.clearSearch();
    await nextFrame();
    expect(m.renderer.layer?.matches ?? null).toBeNull();
    expect(events).toEqual([0, 1, 0]);
  });

  test("搜索中来了新输出：结果跟着刷新", async () => {
    const m = await filled();
    await m.view.search("fresh");
    expect((await m.view.search("fresh")).total).toBe(0);
    await m.write("\r\nfresh output");
    await expect.poll(() => m.renderer.layer?.matches?.spans.length ?? 0).toBe(4);
  });

  test("查询乱序及清除后迟到的结果不能覆盖当前查询", async () => {
    const replies = new Map<string, (outcome: TerminalSearchOutcome) => void>();
    const calls: AbortSignal[] = [];
    const m = await mountForTest({
      host: {
        search(query, _options, signal) {
          if (signal) calls.push(signal);
          if (!query) return Promise.resolve(null);
          return new Promise<TerminalSearchOutcome>((resolve) => replies.set(query, resolve));
        },
      },
    });
    mounted = m;
    const states: string[] = [];
    m.view.on("search", (state) => states.push(`${state.query}:${state.status}`));
    const original = m.view.search("old");
    await Promise.resolve();
    const current = m.view.search("fresh", { caseSensitive: true });
    await Promise.resolve();
    replies.get("fresh")?.({ total: 0, matches: [] });
    await current;
    replies.get("old")?.({ total: 20, matches: [] });
    await original;
    const pending = m.view.search("clear");
    await Promise.resolve();
    m.view.clearSearch();
    replies.get("clear")?.({ total: 10, matches: [] });
    await pending;
    expect(calls.map((signal) => signal.aborted)).toEqual([true, true, true, true]);
    expect(states).toEqual([
      "old:loading",
      "fresh:loading",
      "fresh:ready",
      "clear:loading",
      ":idle",
    ]);
  });

  test("视图把大小写选项交给真实 libghostty-vt，并在继续输出时保留选项", async () => {
    const m = await filled();
    expect((await m.view.search("LINE-2", { caseSensitive: true })).total).toBe(0);
    await m.write("\r\nLINE-2\r\nline-2");
    await expect.poll(() => m.renderer.layer?.matches?.spans.length ?? 0).toBe(4);
    expect(m.view.searchStep(1)).toMatchObject({ total: 1, index: 0 });
  });

  test("搜索宿主更换立即撤掉旧高亮和选中，恢复能力后按原词重搜", async () => {
    let available = true;
    let replacement = false;
    const recent = {
      start: { row: 0, col: 1 },
      end: { row: 0, col: 3 },
      rectangle: false,
    };
    const moved = {
      start: { row: 3, col: 2 },
      end: { row: 3, col: 4 },
      rectangle: false,
    };
    const calls: [string, boolean | undefined][] = [];
    const m = await mountForTest({
      host: {
        searchAvailable: () => available,
        search(query, options) {
          calls.push([query, options?.caseSensitive]);
          return Promise.resolve({ total: 1, matches: [replacement ? moved : recent] });
        },
      },
    });
    mounted = m;
    await m.view.search("Err", { caseSensitive: true });
    await nextFrame();
    expect(m.renderer.layer?.matches?.active).toBe(0);

    available = false;
    replacement = true;
    m.view.updateSearchAvailability();
    expect(m.view.searchStep(1)).toMatchObject({
      query: "Err",
      index: null,
      status: "unavailable",
    });
    await nextFrame();
    expect(m.renderer.layer?.matches ?? null).toBeNull();
    available = true;
    m.view.updateSearchAvailability();
    expect(m.view.searchStep(1).index).toBeNull();
    await expect.poll(() => m.renderer.layer?.matches?.spans).toEqual(Uint32Array.of(3, 2, 3, 4));
    expect(calls).toEqual([
      ["Err", true],
      ["Err", true],
    ]);
  });

  test("跨页失败保留原项，重试相同快照与编号，同格匹配分别计数", async () => {
    const match = {
      start: { row: 0, col: 1 },
      end: { row: 0, col: 3 },
      rectangle: false,
    };
    const first = {
      total: 1004,
      snapshot: "本次搜索",
      range: { start: 0, end: 1000 },
      matches: Array.from({ length: 1000 }, () => match),
    };
    const requests: number[] = [];
    let failPage = () => {};
    const m = await mountForTest({
      host: {
        search(_query, _options, _signal, page) {
          if (!page) return Promise.resolve(first);
          expect(page.snapshot).toBe(first.snapshot);
          requests.push(page.index);
          if (requests.length === 1)
            return new Promise<null>((resolve) => {
              failPage = () => resolve(null);
            });
          return Promise.resolve({
            ...first,
            range: { start: 1000, end: 1004 },
            matches: [match, match, match, match],
          });
        },
      },
    });
    mounted = m;
    let state: TerminalSearchState | undefined;
    m.view.on("search", (next) => (state = next));
    await m.view.search("needle");
    expect(m.view.searchStep(-1)).toMatchObject({
      status: "page-loading",
      index: 0,
      targetIndex: 1003,
    });
    await expect.poll(() => requests).toEqual([1003]);
    await m.write("\r\n跨页在途时有新输出");
    failPage();
    await expect
      .poll(() => state)
      .toMatchObject({ status: "page-error", index: 0, targetIndex: 1003 });
    await m.write("\r\n新输出");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(state).toMatchObject({ status: "page-error", index: 0, targetIndex: 1003 });
    m.view.retrySearchPage();
    await expect.poll(() => state).toMatchObject({ status: "ready", index: 1003, total: 1004 });
    expect(m.view.searchStep(-1).index).toBe(1002);
    expect(requests).toEqual([1003, 1003]);
  });

  test("离开旧结果版本后丢掉迟到的跨页回执并从新结果起步", async () => {
    const match = {
      start: { row: 0, col: 1 },
      end: { row: 0, col: 3 },
      rectangle: false,
    };
    let resolveLate: (outcome: TerminalSearchOutcome) => void = () => undefined;
    const late = new Promise<TerminalSearchOutcome>((resolve) => {
      resolveLate = resolve;
    });
    let moved = false;
    let fresh = false;
    const states: TerminalSearchState[] = [];
    const m = await mountForTest({
      host: {
        search(_query, _options, _signal, page) {
          if (page) {
            if (moved) return Promise.resolve({ status: "stale", total: 0, matches: [] });
            moved = true;
            return late;
          }
          return Promise.resolve(
            fresh
              ? { total: 1, snapshot: "新版本", matches: [match] }
              : { total: 1004, snapshot: "旧版本", matches: [match] },
          );
        },
      },
    });
    mounted = m;
    m.view.on("search", (state) => states.push(state));
    await m.view.search("needle");
    m.view.searchStep(-1);
    await expect.poll(() => moved).toBe(true);
    fresh = true;
    await m.write("\r\n触发新输出");
    resolveLate({
      total: 1004,
      snapshot: "旧版本",
      range: { start: 1000, end: 1004 },
      matches: [match, match, match, match],
    });
    await expect
      .poll(() => states.at(-1))
      .toMatchObject({ total: 1, index: 0, status: "ready", refreshed: true });
    expect(states.map(({ index }) => index)).not.toContain(1003);
  });

  test("跨页与恢复查询连续遇到输出时结束等待，仍能重新搜索", async () => {
    const match = { start: { row: 0, col: 1 }, end: { row: 0, col: 3 }, rectangle: false };
    const requests: { page: number | undefined; reply(outcome: TerminalSearchOutcome): void }[] =
      [];
    const m = await mountForTest({
      host: {
        search(query, _options, _signal, page) {
          if (!query) return Promise.resolve(null);
          return new Promise<TerminalSearchOutcome>((reply) =>
            requests.push({ page: page?.index, reply }),
          );
        },
      },
    });
    mounted = m;
    let state: TerminalSearchState | undefined;
    m.view.on("search", (next) => (state = next));
    const initial = m.view.search("needle");
    await expect.poll(() => requests.length).toBe(1);
    requests[0]?.reply({
      total: 1004,
      snapshot: "最早代次",
      range: { start: 0, end: 1000 },
      matches: Array.from({ length: 1000 }, () => match),
    });
    await initial;
    m.view.searchStep(-1);
    await expect.poll(() => requests[1]?.page).toBe(1003);
    await m.write("\r\n输出一");
    requests[1]?.reply({
      total: 1004,
      snapshot: "最早代次",
      range: { start: 1000, end: 1004 },
      matches: [match, match, match, match],
    });
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]?.page).toBeUndefined();
    await m.write("\r\n输出二");
    requests[2]?.reply({ total: 1, snapshot: "旧画面", matches: [match] });
    await expect.poll(() => state).toMatchObject({ status: "refresh-error", index: null });

    const retried = m.view.search("needle");
    await expect.poll(() => requests.length).toBe(4);
    requests[3]?.reply({ total: 1, snapshot: "最新画面", matches: [match] });
    await expect(retried).resolves.toMatchObject({ status: "ready", index: 0, total: 1 });
  });

  test("输出先到时，已确认同一画面仍然有效的分页回执可以应用", async () => {
    const match = { start: { row: 0, col: 0 }, end: { row: 0, col: 1 }, rectangle: false };
    const calls: { index: number; reply(outcome: TerminalSearchOutcome): void }[] = [];
    const m = await mountForTest({
      host: {
        search(query, _options, _signal, page) {
          if (!query) return Promise.resolve(null);
          return new Promise<TerminalSearchOutcome>((reply) =>
            calls.push({ index: page?.index ?? 0, reply }),
          );
        },
      },
    });
    mounted = m;
    let state: TerminalSearchState | undefined;
    m.view.on("search", (next) => (state = next));
    const first = m.view.search("needle");
    await expect.poll(() => calls.length).toBe(1);
    await m.write("\r\n首屏换到新画面");
    calls[0]?.reply({
      total: 1004,
      snapshot: "同一订阅的结果",
      range: { start: 0, end: 1000 },
      matches: Array.from({ length: 1000 }, () => match),
      isCurrent: () => true,
    });
    await expect(first).resolves.toMatchObject({ status: "ready", total: 1004, index: 0 });
    m.view.searchStep(-1);
    await expect.poll(() => calls[1]?.index).toBe(1003);
    await m.write("\r\n续页等待画面帧应用");
    calls[1]?.reply({
      total: 1004,
      snapshot: "同一订阅的结果",
      range: { start: 1000, end: 1004 },
      matches: [match, match, match, match],
      isCurrent: () => true,
    });
    await expect.poll(() => state).toMatchObject({ status: "ready", total: 1004, index: 1003 });
    expect(calls).toHaveLength(2);
  });

  test("旧单页搜索刷新后保留同格重复匹配的原序号和重复位次", async () => {
    const match = (col: number) => ({
      start: { row: 0, col },
      end: { row: 0, col: col + 1 },
      rectangle: false,
    });
    let outputChanged = false;
    const m = await mountForTest({
      host: {
        search() {
          return Promise.resolve(
            outputChanged
              ? { total: 4, matches: [match(8), match(1), match(4), match(4)] }
              : { total: 3, matches: [match(1), match(4), match(4)] },
          );
        },
      },
    });
    mounted = m;
    const states: TerminalSearchState[] = [];
    m.view.on("search", (next) => states.push(next));
    await m.view.search("needle");
    m.view.searchStep(1);
    expect(m.view.searchStep(1).index).toBe(2);
    await m.write("\r\n结果列表未变");
    await expect.poll(() => states.length).toBeGreaterThan(4);
    expect(states.at(-1)).toMatchObject({ status: "ready", total: 3, index: 2 });
    outputChanged = true;
    await m.write("\r\n新输出");
    await expect.poll(() => states.at(-1)).toMatchObject({ status: "ready", total: 4, index: 3 });
  });

  test("大小写切换后，旧查询在途的后一页无法覆盖新结果", async () => {
    const match = { start: { row: 0, col: 0 }, end: { row: 0, col: 1 }, rectangle: false };
    let reply: (outcome: TerminalSearchOutcome) => void = () => {};
    let waiting = false;
    const m = await mountForTest({
      host: {
        search(_query, options, _signal, page) {
          if (page) {
            waiting = true;
            return new Promise<TerminalSearchOutcome>((resolve) => (reply = resolve));
          }
          return Promise.resolve(
            options?.caseSensitive
              ? { total: 1, snapshot: "新大小写", matches: [match] }
              : {
                  total: 1004,
                  snapshot: "旧大小写",
                  range: { start: 0, end: 1000 },
                  matches: Array.from({ length: 1000 }, () => match),
                },
          );
        },
      },
    });
    mounted = m;
    const states: TerminalSearchState[] = [];
    m.view.on("search", (state) => states.push(state));
    await m.view.search("NEEDLE");
    m.view.searchStep(-1);
    await expect.poll(() => waiting).toBe(true);
    await m.view.search("NEEDLE", { caseSensitive: true });
    reply({
      total: 1004,
      snapshot: "旧大小写",
      range: { start: 1000, end: 1004 },
      matches: [match, match, match, match],
    });
    await nextFrame();
    expect(states.at(-1)).toMatchObject({ total: 1, index: 0 });
    expect(states.map(({ index }) => index)).not.toContain(1003);
  });
});
