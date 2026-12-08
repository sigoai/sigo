import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { CELL_WORDS, EXTRA_WORDS, INFO } from "@sigo/terminal-vt/layout";
import { BACKGROUND_SCROLLBACK_LINES, createVtRuntime } from "@sigo/terminal-vt/vt";
import { describe, expect, it, vi } from "vitest";

import { HISTORY_PAGE_LINES, HistoryCache, type HistoryPage } from "./history-cache.ts";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
function resolveVtWasmPath(): string | undefined {
  try {
    const resolved = nodeRequire.resolve("@sigo/terminal-vt/ghostty-vt.wasm");
    return existsSync(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

const COLS = 8;

/** Build one page from line texts (stores code point only per cell). */
function page(start: number, texts: readonly string[], extra: Partial<HistoryPage> = {}) {
  const cells = new Uint32Array(texts.length * COLS * CELL_WORDS);
  texts.forEach((text, row) =>
    Array.from(text)
      .slice(0, COLS)
      .forEach((char, col) => {
        cells[(row * COLS + col) * CELL_WORDS] = char.codePointAt(0) ?? 0;
      }),
  );
  return {
    start,
    rows: texts.length,
    cols: COLS,
    cells,
    extras: new Uint32Array(texts.length * EXTRA_WORDS),
    scrollback: 0,
    held: false,
    ...extra,
  } satisfies HistoryPage;
}

function lines(start: number, count: number, prefix = "L") {
  return Array.from({ length: count }, (_, index) => `${prefix}${start + index}`);
}

/** Record each fetch call so tests control when and what to reply. */
function harness(trimFrom = 10_000) {
  const calls: { start: number; count: number; reply: (page: HistoryPage) => void }[] = [];
  const arrived = vi.fn();
  const cache = new HistoryCache({
    fetch: (start, count) => new Promise((resolve) => calls.push({ start, count, reply: resolve })),
    arrived,
    trimFrom,
  });
  return { cache, calls, arrived };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("本地回看历史缓存", () => {
  it("缺页时先给空并按页读一次，页到了再给出文字并通知重画", async () => {
    const { cache, calls, arrived } = harness();
    cache.observe(300, COLS, true);
    expect(cache.text(130)).toBeUndefined();
    expect(cache.text(140)).toBeUndefined();
    expect(calls.map(({ start, count }) => [start, count])).toEqual([[128, HISTORY_PAGE_LINES]]);
    calls[0]?.reply(page(128, lines(128, 128)));
    await settle();
    expect(arrived).toHaveBeenCalledTimes(1);
    expect(cache.text(130)).toBe("L130");
    expect(cache.text(255)).toBe("L255");
    // Last page requests only the remaining line count.
    cache.text(299);
    expect(calls.at(-1)).toMatchObject({ start: 256, count: 44 });
  });

  it("新输出只追加历史：已缓存的行号不变；历史变短或列数变化时整份作废，晚到的旧回复丢掉", async () => {
    const { cache, calls } = harness();
    cache.observe(128, COLS, true);
    cache.text(0);
    calls[0]?.reply(page(0, lines(0, 128)));
    await settle();
    cache.observe(200, COLS, true);
    expect(cache.text(5)).toBe("L5");
    expect(calls).toHaveLength(1);

    cache.text(150);
    cache.observe(50, COLS, true);
    expect(cache.text(5)).toBeUndefined();
    calls[1]?.reply(page(128, lines(128, 72, "OLD")));
    calls[2]?.reply(page(0, lines(0, 50, "NEW")));
    await settle();
    expect(cache.text(5)).toBe("NEW5");
    cache.observe(50, COLS + 2, false);
    expect(cache.text(5)).toBeUndefined();
  });

  it("到上限后的新输出让缓存过期：先照旧画，再按页重要并换成新内容", async () => {
    const { cache, calls } = harness(256);
    cache.observe(256, COLS, true);
    cache.text(0);
    calls[0]?.reply(page(0, lines(0, 128)));
    await settle();
    cache.observe(256, COLS, true);
    expect(cache.text(0)).toBe("L0");
    expect(calls).toHaveLength(2);
    calls[1]?.reply(page(0, lines(40, 128)));
    await settle();
    expect(cache.text(0)).toBe("L40");
    // Without new output (cursor or title only), cache does not go stale.
    cache.observe(256, COLS, false);
    cache.text(0);
    expect(calls).toHaveLength(2);
  });

  it("marks cached pages stale on new output when byte-cap trimming is active below trimFrom", async () => {
    const { cache, calls } = harness(10_000);
    cache.observe(8800, COLS, true, true);
    cache.text(0);
    calls[0]?.reply(page(0, lines(0, 128)));
    await settle();
    expect(cache.text(0)).toBe("L0");

    // Byte-capped page eviction plus new output landed at >= previous length while still < 10,000 lines.
    cache.observe(8820, COLS, true, true);
    expect(cache.text(0)).toBe("L0");
    expect(calls).toHaveLength(2);
    calls[1]?.reply(page(0, lines(365, 128)));
    await settle();
    expect(cache.text(0)).toBe("L365");
  });

  it("同步输出压着发布时读到的页不用；在已缓存行里只认唯一匹配", async () => {
    const { cache, calls, arrived } = harness();
    cache.observe(128, COLS, true);
    cache.text(0);
    calls[0]?.reply(page(0, lines(0, 128), { held: true }));
    await settle();
    expect(arrived).not.toHaveBeenCalled();
    expect(cache.text(0)).toBeUndefined();
    calls[1]?.reply(page(0, ["alpha", "beta", "alpha"]));
    await settle();
    expect(cache.findCached("beta")).toBe(1);
    expect(cache.findCached("alpha")).toBeUndefined();
    expect(cache.findCached(" ")).toBeUndefined();
  });

  it.runIf(resolveVtWasmPath() !== undefined || process.env.CI !== undefined)(
    "invalidates cached pages against real wasm VT when rich 24-bit SGR + CJK floods hit the 2 MB byte cap below 2,000 lines while deferring history RenderState until scrolled",
    async () => {
      const wasmPath = resolveVtWasmPath();
      if (!wasmPath) throw new Error("Missing ghostty-vt.wasm");
      const module = await WebAssembly.compile(new Uint8Array(readFileSync(wasmPath)));
      const runtime = await createVtRuntime(module);
      const vt = runtime.createTerminal(120, 24, BACKGROUND_SCROLLBACK_LINES);
      const encoder = new TextEncoder();
      const buildRichLines = (start: number, count: number): Uint8Array => {
        let out = "";
        for (let i = 0; i < count; i += 1) {
          const line = start + i;
          out += `ROW-${String(line).padStart(6, "0")} `;
          for (let seg = 0; seg < 8; seg += 1) {
            const seed = line * 8 + seg;
            const r = (seed * 37) & 0xff;
            const g = (seed * 73) & 0xff;
            const b = (seed * 139) & 0xff;
            out += `\x1b[1;38;2;${r};${g};${b};48;2;${b};${r};${g}m终端宽字${seg}`;
          }
          out += "\x1b[0m\r\n";
        }
        return encoder.encode(out);
      };

      const arrived = vi.fn();
      const cache = new HistoryCache({
        trimFrom: BACKGROUND_SCROLLBACK_LINES,
        arrived,
        fetch: async (start, count) => {
          const slice = vt.history(start, count);
          return {
            ...slice,
            scrollback: vt.capture().info[INFO.scrollback] ?? 0,
            held: false,
          };
        },
      });

      let firstFrame = vt.capture();
      for (let cursor = 0; cursor < 3450; cursor += 115) {
        vt.write(buildRichLines(cursor, 115));
        firstFrame = vt.capture();
      }
      const firstScrollback = firstFrame.info[INFO.scrollback] ?? 0;
      expect(firstScrollback).toBeGreaterThan(0);
      expect(firstScrollback).toBeLessThan(BACKGROUND_SCROLLBACK_LINES);
      expect(firstFrame.info[INFO.scrollbackTrimmed]).toBe(1);
      expect(vt.hasHistoryState).toBe(false);

      cache.observe(
        firstScrollback,
        firstFrame.cols,
        true,
        firstFrame.info[INFO.scrollbackTrimmed] === 1,
      );
      // Still unallocated until the user scrolls back and requests line 0.
      expect(vt.hasHistoryState).toBe(false);
      expect(cache.text(0)).toBeUndefined();
      await settle();
      expect(vt.hasHistoryState).toBe(true);
      const firstOldest = cache.text(0);
      expect(firstOldest).toMatch(/^ROW-\d{6} /);

      // Write another rich SGR + CJK batch: scrollback remains < 2,000 lines, but INFO.scrollbackTrimmed === 1 marks HistoryCache stale.
      vt.write(buildRichLines(3000, 600));
      const secondFrame = vt.capture();
      const secondScrollback = secondFrame.info[INFO.scrollback] ?? 0;
      expect(secondScrollback).toBeLessThan(BACKGROUND_SCROLLBACK_LINES);
      expect(secondFrame.info[INFO.scrollbackTrimmed]).toBe(1);
      cache.observe(
        secondScrollback,
        secondFrame.cols,
        true,
        secondFrame.info[INFO.scrollbackTrimmed] === 1,
      );

      // Stale read returns previous line without blank flash while triggering background re-fetch of shifted history.
      expect(cache.text(0)).toBe(firstOldest);
      await settle();
      const secondOldest = cache.text(0);
      expect(secondOldest).toMatch(/^ROW-\d{6} /);
      expect(secondOldest).not.toBe(firstOldest);
      vt.free();
    },
  );
});
