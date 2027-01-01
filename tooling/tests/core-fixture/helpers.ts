// Shared acceptance-test helpers: core teardown, JSON-RPC, canvas screen capture, and pane seeding.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";

import { expect, type Page } from "@playwright/test";

/**
 * Stop an isolated real core and wait until its process is gone. `hc server stop` replies before the core has finished exiting,
 * so removing its state directory right after can race the core's last writes (ENOTEMPTY from rmSync). The pid is read
 * before stopping because `hc server status` on a stopped core would start a new one.
 */
export async function stopCoreAndWait(exec: (...args: string[]) => string) {
  const { pid } = JSON.parse(exec("server", "status", "--json")) as { pid?: number };
  exec("server", "stop");
  if (pid !== undefined) await waitForProcessesExit([pid], "core");
}

/**
 * Wait until every listed process is gone (shared by core and desktop teardown, SIGO-381). Stop requests and
 * close() calls can return before a process finishes exiting; removing its state directory right after races its last
 * SQLite writes (ENOTEMPTY from rmSync, `disk I/O error` in the process).
 */
export async function waitForProcessesExit(pids: readonly number[], label: string) {
  await expect
    .poll(() => pids.filter(processAlive), {
      message: `${label} PIDs still running after stop`,
      timeout: 15_000,
    })
    .toEqual([]);
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Run cleanup steps sequentially (equivalent to nested try/finally): if an earlier step throws, later steps still run so cores or directories don't leak;
 * throws the first error after all steps complete.
 */
export async function cleanUp(...steps: (() => unknown)[]) {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw errors[0];
}

/**
 * Default destination for acceptance screenshots: `.scratch/evidence/<ticket>/` in the main checkout (gitignored), avoiding temp roots deleted by `finally`.
 * `SIGO_EVIDENCE_DIR` overrides this verbatim. When running in a worktree, resolves back to the main checkout via `git rev-parse --git-common-dir`
 * so evidence does not disappear when the worktree is removed.
 */
export function evidenceDir(ticket: string): string {
  if (process.env.SIGO_EVIDENCE_DIR) {
    mkdirSync(process.env.SIGO_EVIDENCE_DIR, { recursive: true });
    return process.env.SIGO_EVIDENCE_DIR;
  }
  let root = process.cwd();
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (common) root = dirname(resolve(root, common));
  } catch {
    // Not inside a git checkout (e.g. an unpacked evaluation environment): fall back to current directory.
  }
  const directory = join(root, ".scratch", "evidence", ticket);
  mkdirSync(directory, { recursive: true });
  return directory;
}

/**
 * Assert that the document version stays at `expected` for at least one poll cycle (default 6s, covering the 5s layout poll).
 * Fails immediately with the changed value if modified within the window, instead of sleeping a fixed duration then checking once.
 */
export async function expectStableVersion(
  readVersion: () => Promise<number>,
  expected: number,
  { windowMs = 6_000, timeoutMs = 20_000 } = {},
) {
  const started = Date.now();
  await expect
    .poll(
      async () => {
        const version = await readVersion();
        if (version !== expected)
          throw new Error(`文档版本在 ${windowMs}ms 内从 ${expected} 变成 ${version}。`);
        return Date.now() - started >= windowMs;
      },
      { timeout: timeoutMs, intervals: [500] },
    )
    .toBe(true);
}

export async function readProbe(path: string) {
  const socket = createConnection(path).setEncoding("utf8");
  let json = "";
  for await (const chunk of socket) json += chunk;
  return JSON.parse(json) as {
    pid: number;
    grid: [number, number];
    keys: string;
    tick?: number;
    firstKeyAt?: number;
    resizeRedraws?: number;
    /** `colsxrows` grids recorded in order whenever SIGWINCH arrives. */
    winchGrids?: string[];
  };
}

/** Send one JSON-RPC request to core (e.g. `terminal.kill`) and return the raw reply (including `result` or `error`). */
export async function coreRpc(socketPath: string, method: string, params: object = {}) {
  const socket = createConnection(socketPath).setEncoding("utf8");
  try {
    socket.write(
      [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1 } }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
        "",
      ].join("\n"),
    );
    let pending = "";
    for await (const chunk of socket) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const reply = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown };
        if (reply.id === 2) return reply;
      }
    }
    throw new Error("Core did not reply.");
  } finally {
    socket.destroy();
  }
}

/**
 * For Playwright locators: select only elements exposed in front. The workbench mounts layers per computer/core (ADR-0028);
 * hidden layers only clip with clip-path and still lay out, so `:visible` still considers them visible; background Spaces and Tabs inside layers are `hidden`.
 * Appending this excludes both.
 */
export const SHOWN = ":not([data-layer-hidden] *):visible";

export async function captureScreen(page: Page) {
  await page.addInitScript(() => {
    // Record every glyph drawn to canvas by coordinates; when the renderer clears a line (full-row background fillRect),
    // clears the screen (full-canvas fillRect), or calls clearRect, remove glyphs inside that rectangle too,
    // otherwise stale cells remain and "keep last frame" assertions would false-pass.
    // Index cells by y row: during full-screen redraw, the renderer calls fillRect once per cell, so scanning all cells per rect is O(N^2)
    // and redrawing a 200x120 screen would freeze the page for seconds.
    type Cell = [number, number, string];
    type Painted = { cells: Map<string, Cell>; rows: Map<number, Set<string>> };
    const paints = new WeakMap<HTMLCanvasElement, Painted>();
    const queued = new WeakSet<HTMLCanvasElement>();
    const publish = (canvas: HTMLCanvasElement, { cells }: Painted) => {
      if (queued.has(canvas)) return;
      queued.add(canvas);
      queueMicrotask(() => {
        queued.delete(canvas);
        canvas.dataset.painted = JSON.stringify(
          [...cells.entries()].map(([key, [, , text]]) => [key, text]),
        );
      });
    };
    const paintedOf = (canvas: HTMLCanvasElement) => {
      let painted = paints.get(canvas);
      if (!painted) {
        painted = { cells: new Map(), rows: new Map() };
        paints.set(canvas, painted);
      }
      return painted;
    };
    const erase = (canvas: HTMLCanvasElement, x: number, y: number, w: number, h: number) => {
      const painted = paints.get(canvas);
      if (!painted?.cells.size) return;
      const [left, right] = w < 0 ? [x + w, x] : [x, x + w];
      const [top, bottom] = h < 0 ? [y + h, y] : [y, y + h];
      let erased = false;
      for (const [cy, keys] of painted.rows) {
        if (cy < top || cy > bottom) continue;
        for (const key of keys) {
          const cell = painted.cells.get(key);
          if (cell && cell[0] >= left && cell[0] < right) {
            painted.cells.delete(key);
            keys.delete(key);
            erased = true;
          }
        }
        if (!keys.size) painted.rows.delete(cy);
      }
      if (erased) publish(canvas, painted);
    };
    const prototype = CanvasRenderingContext2D.prototype;
    const { fillText, fillRect, clearRect } = prototype;
    prototype.fillText = function (text, x, y, maxWidth) {
      if (maxWidth === undefined) fillText.call(this, text, x, y);
      else fillText.call(this, text, x, y, maxWidth);
      const painted = paintedOf(this.canvas);
      const key = `${y},${x}`;
      painted.cells.set(key, [x, y, text]);
      let row = painted.rows.get(y);
      if (!row) {
        row = new Set();
        painted.rows.set(y, row);
      }
      row.add(key);
      publish(this.canvas, painted);
    };
    prototype.fillRect = function (x, y, w, h) {
      fillRect.call(this, x, y, w, h);
      erase(this.canvas, x, y, w, h);
    };
    prototype.clearRect = function (x, y, w, h) {
      clearRect.call(this, x, y, w, h);
      erase(this.canvas, x, y, w, h);
    };
  });
  // Under single-canvas (ADR-0028), the page has a stage canvas and per-pane placeholder canvases: default to reading the single exposed pane placeholder canvas.
  const MISSING_HOOKS =
    "Missing window.sigoTerminalScreen on a canvas stage: rebuild with `pnpm build:test` before running Playwright.";
  return (canvas = page.locator(`.terminal-viewport canvas${SHOWN}`)) =>
    canvas
      .evaluate(
        async (canvas, missingHooks) => {
          // Rust renderer (desktop default since SIGO-187) draws inside a Worker so fillText cannot be intercepted: read viewport text from its debug hook instead (`pnpm build:test`).
          const host: unknown = Reflect.get(window, "sigoTerminalScreen");
          const screenText =
            host && typeof host === "object" ? Reflect.get(host, "screenText") : undefined;
          if (canvas.dataset.painted === undefined) {
            if (typeof screenText === "function") {
              const text: unknown = await screenText(canvas);
              if (typeof text === "string") return text;
            } else if (canvas.closest("[data-canvas-stage]")) {
              throw new Error(missingHooks);
            }
          }
          const cells: [string, string][] = JSON.parse(canvas.dataset.painted ?? "[]");
          return cells
            .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
            .map(([, text]) => text)
            .join("");
        },
        MISSING_HOOKS,
        { timeout: 1000 },
      )
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.includes(MISSING_HOOKS)) throw error;
        return "";
      });
}

/** Read and write the shared layout document (herdr-app) directly in core to seed or verify layouts. */
export async function layoutRpc(
  socketPath: string,
  method: "doc.get" | "doc.set",
  params: object = {},
) {
  const socket = createConnection(socketPath).setEncoding("utf8");
  try {
    socket.write(
      [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "hello",
          params: { generation: 1 },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method,
          params: { name: "herdr-app", ...params },
        }),
        "",
      ].join("\n"),
    );
    let pending = "";
    for await (const chunk of socket) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const reply = JSON.parse(line);
        if (reply.id === 2) return reply;
      }
    }
    throw new Error("Core did not reply.");
  } finally {
    socket.destroy();
  }
}

/** Put startCore's main probe into the shared layout to run acceptance through the full pane entry point. */
export async function seedSinglePaneSpace(socketPath: string, address = "t7") {
  const reply = await layoutRpc(socketPath, "doc.set", {
    version: 0,
    value: {
      spaces: [
        {
          id: "probe-space",
          name: "探针 Space",
          folder: "",
          tabs: [
            {
              id: "probe-tab",
              name: "探针标签",
              root: { id: "probe-pane", type: "block", content: { terminal: address } },
            },
          ],
        },
      ],
    },
  });
  expect(reply.result).toEqual({ version: 1 });
}
