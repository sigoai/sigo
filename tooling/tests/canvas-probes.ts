import type { Locator, Page } from "@playwright/test";

/** Distinguish an unmounted workbench from a mounted production build that lacks screen instrumentation. */
export async function requireScreenText(page: Page) {
  const missing = "此验收需要测试构建的画面与接管埋点，请先运行 pnpm build:test。";
  // Production builds (`pnpm build`) never attach sigoTerminalScreen: fail fast as missing instrumentation instead of a mysterious timeout.
  const host = await page
    .waitForFunction(
      () => {
        const value: unknown = Reflect.get(window, "sigoTerminalScreen");
        if (!value || typeof value !== "object") return null;
        return { screenText: typeof Reflect.get(value, "screenText") === "function" };
      },
      undefined,
      { timeout: 10_000 },
    )
    .catch((error: unknown) => {
      throw new Error(missing, { cause: error });
    });
  try {
    if (!(await host.jsonValue())?.screenText) throw new Error(missing);
  } finally {
    await host.dispose();
  }
}

// Lightweight canvas hooks for performance tests: O(1) or O(columns) per call rather than captureScreen's full-grid maintenance,
// avoiding inflating tab-switch and echo latencies in the hook itself.

/**
 * Track per-canvas whether probe text has been drawn and total draw calls, plus hidden-tree canvas draws.
 * `KEYS[` is drawn cell by cell via fillText, so seeing `K` marks the probe screen as painted. Also writes tab retention policy to localStorage.
 */
export async function markDraws(
  page: Page,
  retention: "prewarm" | "recent" | "default" = "prewarm",
) {
  await page.addInitScript((retention) => {
    if (retention !== "default") localStorage.setItem("sigo:debug:tab-retention", retention);
    const prototype = CanvasRenderingContext2D.prototype;
    const { fillText } = prototype;
    const state = new WeakMap<HTMLCanvasElement, { keys: boolean; draws: number }>();
    Reflect.set(window, "__drawState", (canvas: HTMLCanvasElement) => state.get(canvas));
    const counts = { hiddenDraws: 0 };
    Reflect.set(window, "__drawCounts", counts);
    prototype.fillText = function (text, x, y, maxWidth) {
      if (maxWidth === undefined) fillText.call(this, text, x, y);
      else fillText.call(this, text, x, y, maxWidth);
      const canvas = this.canvas;
      let entry = state.get(canvas);
      if (!entry) state.set(canvas, (entry = { keys: false, draws: 0 }));
      entry.draws += 1;
      if (text.includes("K")) entry.keys = true;
      if (canvas.closest("[hidden]")) counts.hiddenDraws += 1;
    };
  }, retention);
}

export const hiddenDraws = (page: Page) =>
  page.evaluate(() => (Reflect.get(window, "__drawCounts") as { hiddenDraws: number }).hiddenDraws);

/**
 * Track only what is drawn in the top few rows of each canvas (probe draws `KEYS[...]` starting at row 0):
 * fillText records x and baseline, while fillRect / clearRect delete covered characters. Must be installed after markDraws.
 */
export async function markRowZero(page: Page) {
  await page.addInitScript(() => {
    // Track characters whose baseline falls within the top ROW pixels (~first 3 rows, since long KEYS lines wrap); erase by actual glyph bounds.
    const ROW = 60;
    const rows = new WeakMap<HTMLCanvasElement, Map<number, [number, string]>>();
    const prototype = CanvasRenderingContext2D.prototype;
    const { fillText, fillRect, clearRect } = prototype;
    const cells = (canvas: HTMLCanvasElement) => {
      let row = rows.get(canvas);
      if (!row) rows.set(canvas, (row = new Map()));
      return row;
    };
    const erase = (canvas: HTMLCanvasElement, x: number, y: number, w: number, h: number) => {
      const row = rows.get(canvas);
      if (!row) return;
      for (const [key, [baseline]] of row) {
        const left = key - baseline * 100_000;
        if (left >= x && left < x + w && baseline >= y && baseline <= y + h) row.delete(key);
      }
    };
    prototype.fillText = function (text, x, y, maxWidth) {
      if (maxWidth === undefined) fillText.call(this, text, x, y);
      else fillText.call(this, text, x, y, maxWidth);
      if (y < ROW) cells(this.canvas).set(y * 100_000 + x, [y, text]);
    };
    prototype.fillRect = function (x, y, w, h) {
      fillRect.call(this, x, y, w, h);
      erase(this.canvas, x, y, w, h);
    };
    prototype.clearRect = function (x, y, w, h) {
      clearRect.call(this, x, y, w, h);
      erase(this.canvas, x, y, w, h);
    };
    // Rust renderer (default on Desktop since SIGO-187) paints inside a Worker where fillText cannot be hooked: read its painted viewport text
    // instead (via dev instrumentation `screenText`, async). Keep a synchronous interface here by returning the last read top 3 rows and kicking off
    // the next read -- about one Worker round-trip behind the 2D hook, so Desktop echo latency in perf tests is slightly higher (see SIGO-187 evidence skew).
    const remote = new WeakMap<HTMLCanvasElement, string>();
    const screenText = (canvas: HTMLCanvasElement) => {
      const host: unknown = Reflect.get(window, "sigoTerminalScreen");
      const read = host && typeof host === "object" ? Reflect.get(host, "screenText") : undefined;
      if (typeof read !== "function") return "";
      void (read(canvas) as Promise<string | undefined>).then((text) => {
        if (text !== undefined) remote.set(canvas, text.split("\n").slice(0, 3).join(""));
      });
      return remote.get(canvas) ?? "";
    };
    Reflect.set(window, "__rowZero", (canvas: HTMLCanvasElement) => {
      const own = rows.get(canvas);
      if (own?.size)
        return [...own.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, [, text]]) => text)
          .join("");
      return screenText(canvas);
    });
  });
}

export const rowZero = (canvas: Locator) =>
  canvas
    .evaluate((element) =>
      (Reflect.get(window, "__rowZero") as (canvas: HTMLCanvasElement) => string)(
        element as HTMLCanvasElement,
      ),
    )
    .catch(() => "");
