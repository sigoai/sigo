import { beforeAll, describe, expect, it, vi } from "vitest";

import { ScreenLines } from "../test/screen-lines.ts";
import { createTerminalEngine, type WorkerPort } from "./engine.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";
import { ScreenRows } from "./screen.ts";
import {
  BACKGROUND_SCROLLBACK_BYTES,
  BACKGROUND_SCROLLBACK_LINES,
  RECENT_SCROLLBACK_BYTES,
  RECENT_SCROLLBACK_LINES,
  WRITE_SLICE_BYTES,
} from "./vt.ts";
import { startVtWorker, SYNC_OUTPUT_TIMEOUT_MS } from "./worker.ts";

const available = vtWasmPath() !== undefined || process.env.CI !== undefined;
const encoder = new TextEncoder();
let module: WebAssembly.Module;

/** In-memory WorkerScope: drives startVtWorker synchronously to observe sync publishing, frame numbers, and priority scheduling. */
function createMemoryWorker() {
  let onMessage: ((message: unknown) => void) | undefined;
  const posted: FromWorker[] = [];
  const screens = new Map<string, SharedArrayBuffer>();
  const replies = new Map<number, (message: FromWorker) => void>();

  startVtWorker({
    postMessage(message) {
      posted.push(message);
      if (message.t === "screen") screens.set(message.id, message.buffer);
      if (message.t === "reply" || message.t === "failed") {
        const resolve = replies.get(message.req);
        replies.delete(message.req);
        resolve?.(message);
      }
    },
    onMessage(handler) {
      onMessage = handler;
    },
  });

  const deliver = (message: ToWorker) => {
    onMessage?.(message);
  };

  let nextReq = 1;
  const request = (build: (req: number) => ToWorker) =>
    new Promise<FromWorker>((resolve) => {
      const req = nextReq++;
      replies.set(req, resolve);
      deliver(build(req));
    });

  return { posted, screens, deliver, request };
}

async function initMemoryWorker() {
  const worker = createMemoryWorker();
  worker.deliver({ t: "init", module, memoryLimitBytes: 512 * 1024 * 1024 });
  await expect.poll(() => worker.posted.some((m) => m.t === "ready")).toBe(true);
  return worker;
}

describe.runIf(available)("解析 worker 调度与积压发布节制（SIGO-323）", () => {
  beforeAll(async () => {
    module = await loadVtModule();
  });

  it("空载小包同步解析并发布进 SAB，不经多余宏任务跳转", async () => {
    const worker = await initMemoryWorker();
    worker.deliver({ t: "mount", id: "a", cols: 40, rows: 6, scrollback: 100 });
    const buffer = worker.screens.get("a");
    if (!buffer) throw new Error("未收到屏幕 SAB");
    const screen = new ScreenLines(buffer);
    const before = screen.read();
    if (!before) throw new Error("未读到初始画面");

    // Deliver single-key echo synchronously without awaiting any macrotask or microtask; SAB is updated immediately.
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("x") });
    const after = screen.read();
    if (!after) throw new Error("未读到更新画面");
    expect(after.frame).toBe(before.frame + 1);
    expect(screen.lines()[0]).toBe("x");
  });

  it("counts fed output bytes in the screen header for the presentation output clock", async () => {
    const worker = await initMemoryWorker();
    worker.deliver({ t: "mount", id: "a", cols: 40, rows: 6, scrollback: 100 });
    const buffer = worker.screens.get("a");
    if (!buffer) throw new Error("No screen SAB received");
    const rows = new ScreenRows(buffer);
    expect(rows.bytes).toBe(0);
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("hello") });
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("\r\nworld!") });
    expect(rows.bytes).toBe(13);
  });

  it("积压期节制 64 KiB 切片级冗余 publish，同时 flush 与 DEC 2026 语义完整", async () => {
    const worker = await initMemoryWorker();
    worker.deliver({ t: "mount", id: "a", cols: 60, rows: 10, scrollback: 1000 });
    const buffer = worker.screens.get("a");
    if (!buffer) throw new Error("未收到屏幕 SAB");
    const screen = new ScreenLines(buffer);
    const initial = screen.read();
    if (!initial) throw new Error("未读到初始画面");

    // Push 16 consecutive 64 KiB slices (1 MiB) plus an end marker: should not publish once per 64 KiB slice in between.
    const slice = encoder
      .encode(`${"A".repeat(60)}\r\n`.repeat(Math.ceil(WRITE_SLICE_BYTES / 62)))
      .subarray(0, WRITE_SLICE_BYTES);
    for (let i = 0; i < 16; i += 1) worker.deliver({ t: "write", id: "a", bytes: slice });
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("\r\nEND-MARKER") });

    const reply = await worker.request((req) => ({ t: "flush", req }));
    expect(reply.t).toBe("reply");
    const afterFlood = screen.read();
    if (!afterFlood) throw new Error("未读到刷屏后画面");
    expect(screen.lines().some((line) => line.includes("END-MARKER"))).toBe(true);
    // With a 16+ slice backlog, SAB publish count stays well below 16 (throttles redundant publishes).
    expect(afterFlood.frame - initial.frame).toBeLessThan(10);

    // DEC 2026 synchronized output holds publishing, releases after timeout, and resumes when disabled.
    const beforeSync = afterFlood.frame;
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("\x1b[?2026h\r\nHELD-LINE") });
    await worker.request((req) => ({ t: "flush", req }));
    expect(screen.read()?.frame).toBe(beforeSync);

    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + SYNC_OUTPUT_TIMEOUT_MS + 50);
    try {
      worker.deliver({ t: "write", id: "a", bytes: encoder.encode("!") });
      await worker.request((req) => ({ t: "flush", req }));
      const afterTimeout = screen.read();
      expect(afterTimeout?.frame).toBeGreaterThan(beforeSync);
      expect(screen.lines().some((line) => line.includes("HELD-LINE!"))).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("\x1b[?2026l\r\nRELEASED") });
    await worker.request((req) => ({ t: "flush", req }));
    expect(screen.read()?.frame).toBeGreaterThan(beforeSync);
    expect(screen.lines().some((line) => line.includes("RELEASED"))).toBe(true);
  });

  it("同 worker 内聚焦/小队列终端优先于刷屏终端执行 feed 与 publish", async () => {
    const worker = await initMemoryWorker();
    worker.deliver({ t: "mount", id: "flood", cols: 60, rows: 10, scrollback: 1000 });
    worker.deliver({ t: "mount", id: "focus", cols: 60, rows: 10, scrollback: 1000 });
    worker.deliver({ t: "priority", id: "focus" });

    const floodBuf = worker.screens.get("flood");
    const focusBuf = worker.screens.get("focus");
    if (!floodBuf || !focusBuf) throw new Error("未收到屏幕 SAB");
    const floodScreen = new ScreenLines(floodBuf);
    const focusScreen = new ScreenLines(focusBuf);
    floodScreen.read();
    focusScreen.read();

    // Queue a 2 MiB backlog into flood first (with trailing FLOOD-END), then write a single-byte echo to focus.
    const chunk = encoder.encode(`${"F".repeat(58)}\r\n`.repeat(1100));
    for (let i = 0; i < 32; i += 1) worker.deliver({ t: "write", id: "flood", bytes: chunk });
    worker.deliver({ t: "write", id: "flood", bytes: encoder.encode("\r\nFLOOD-END") });
    worker.deliver({ t: "write", id: "focus", bytes: encoder.encode("Z") });

    // focus should publish "Z" immediately long before flood drains (before FLOOD-END appears).
    focusScreen.read();
    floodScreen.read();
    expect(focusScreen.lines()[0]).toBe("Z");
    expect(floodScreen.lines().some((line) => line.includes("FLOOD-END"))).toBe(false);

    // After the final flush, all of flood's content arrives intact.
    await worker.request((req) => ({ t: "flush", req }));
    floodScreen.read();
    expect(floodScreen.lines().some((line) => line.includes("FLOOD-END"))).toBe(true);
  });

  it("TerminalEngine.setPriority 与 write({ transfer: true }) 正确路由并零拷贝转移独占缓冲", async () => {
    const calls: { message: ToWorker; transfer: Transferable[] | undefined }[] = [];
    const spawn = (): WorkerPort => ({
      postMessage(message, transfer) {
        calls.push({ message, transfer });
      },
      listen() {
        // Pure routing assertion; no reply needed.
      },
      terminate() {
        // No cleanup needed.
      },
    });
    const engine = createTerminalEngine({ module, spawn, workers: 2 });
    try {
      engine.mount("t1", { cols: 80, rows: 24 });
      engine.mount("t2", { cols: 80, rows: 24, history: "background" });
      expect(calls.find((c) => c.message.t === "mount" && c.message.id === "t1")?.message).toEqual({
        t: "mount",
        id: "t1",
        cols: 80,
        rows: 24,
        scrollback: RECENT_SCROLLBACK_LINES,
        scrollbackBytes: RECENT_SCROLLBACK_BYTES,
      });
      expect(calls.find((c) => c.message.t === "mount" && c.message.id === "t2")?.message).toEqual({
        t: "mount",
        id: "t2",
        cols: 80,
        rows: 24,
        scrollback: BACKGROUND_SCROLLBACK_LINES,
        scrollbackBytes: BACKGROUND_SCROLLBACK_BYTES,
      });
      engine.setHistory("t1", "background");
      expect(calls.at(-1)?.message).toEqual({
        t: "scrollback",
        id: "t1",
        lines: BACKGROUND_SCROLLBACK_LINES,
        maxBytes: BACKGROUND_SCROLLBACK_BYTES,
      });
      engine.setHistory("t1", "recent");
      expect(calls.at(-1)?.message).toEqual({
        t: "scrollback",
        id: "t1",
        lines: RECENT_SCROLLBACK_LINES,
        maxBytes: RECENT_SCROLLBACK_BYTES,
      });
      engine.setPriority("t2");
      expect(calls.some((c) => c.message.t === "priority" && c.message.id === "t2")).toBe(true);

      const copyBuf = new Uint8Array([1, 2, 3]);
      engine.write("t1", copyBuf);
      await Promise.resolve();
      expect(calls.at(-1)?.transfer).toBeUndefined();

      const ownBuf = new Uint8Array([4, 5, 6]);
      engine.write("t1", ownBuf, { transfer: true });
      await Promise.resolve();
      expect(calls.at(-1)?.transfer).toEqual([ownBuf.buffer]);
      expect(calls.at(-1)?.message).toStrictEqual({ t: "write", id: "t1", bytes: ownBuf });

      // Do not transfer the entire backing buffer for a subarray view, avoiding breaking sibling slices.
      const parent = new Uint8Array(16);
      const view = parent.subarray(4, 8);
      engine.write("t1", view, { transfer: true });
      await Promise.resolve();
      expect(calls.at(-1)?.transfer).toBeUndefined();

      const tagged = new Uint8Array([7, 8]);
      engine.write("t1", tagged, { transfer: true, traces: [42] });
      await Promise.resolve();
      expect(calls.at(-1)).toStrictEqual({
        message: { t: "write", id: "t1", bytes: tagged, traces: [{ id: 42, end: 2 }] },
        transfer: [tagged.buffer],
      });

      engine.write("t1", new Uint8Array([1, 2]));
      engine.write("t1", new Uint8Array([3]), { traces: [43] });
      engine.write("t1", new Uint8Array([4, 5]), { traces: [44, 45] });
      engine.write("t1", new Uint8Array([6]));
      await Promise.resolve();
      expect(calls.at(-1)?.message).toStrictEqual({
        t: "write",
        id: "t1",
        bytes: new Uint8Array([1, 2, 3, 4, 5, 6]),
        traces: [
          { id: 43, end: 3 },
          { id: 44, end: 5 },
          { id: 45, end: 5 },
        ],
      });
    } finally {
      engine.dispose();
    }
  });

  it("early 回放期间同步快路径触发内存溢出后立即中止，不执行后续写入也不重复上报 overflow", async () => {
    const worker = createMemoryWorker();
    // Enqueue mount and two small writes before init completes (both enter the early queue and replay synchronously after init).
    worker.deliver({ t: "init", module, memoryLimitBytes: 1 });
    worker.deliver({ t: "mount", id: "a", cols: 40, rows: 6, scrollback: 100 });
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("FIRST") });
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("SECOND") });

    await expect.poll(() => worker.posted.some((m) => m.t === "overflow")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Only one overflow is reported, and the second write (SECOND) is aborted before publishing to the screen.
    const overflows = worker.posted.filter((m) => m.t === "overflow");
    expect(overflows).toHaveLength(1);
    const buffer = worker.screens.get("a");
    if (!buffer) throw new Error("未收到屏幕 SAB");
    const screen = new ScreenLines(buffer);
    screen.read();
    expect(screen.lines()[0]).toBe("FIRST");
  });
});

describe.runIf(available)("kitty image placements and pixels (SIGO-304)", () => {
  beforeAll(async () => {
    module = await loadVtModule();
  });

  const pixel = Buffer.from([10, 20, 30, 255]).toString("base64");
  const place = (id: number) => encoder.encode(`\x1b_Ga=T,f=32,s=1,v=1,i=${id},q=2;${pixel}\x1b\\`);

  it("publishes placements with the frame and sends pixels once per placed image", async () => {
    const worker = await initMemoryWorker();
    worker.deliver({ t: "mount", id: "a", cols: 20, rows: 5, scrollback: 100 });
    worker.deliver({ t: "cell", id: "a", width: 8, height: 16 });
    const buffer = worker.screens.get("a");
    if (!buffer) throw new Error("no screen SAB");
    const screen = new ScreenLines(buffer);

    const flush = () => worker.request((req) => ({ t: "flush", req }));
    worker.deliver({ t: "write", id: "a", bytes: place(11) });
    await flush();
    const snapshot = screen.read();
    expect(snapshot?.placements.length).toBe(16);
    expect(snapshot?.placements[0]).toBe(11);
    const images = () => worker.posted.filter((message) => message.t === "image");
    expect(images()).toHaveLength(1);
    expect(images()[0]).toMatchObject({
      id: "a",
      image: 11,
      frame: snapshot?.frame,
      width: 1,
      height: 1,
    });
    expect(Array.from((images()[0] as { rgba: Uint8Array }).rgba)).toEqual([10, 20, 30, 255]);

    // Text output republishes the same placement without resending pixels.
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("text") });
    await flush();
    expect(images()).toHaveLength(1);

    // Deleting forgets the image, so placing the same id again sends the new pixels.
    worker.deliver({ t: "write", id: "a", bytes: encoder.encode("\x1b_Ga=d,d=A,q=2\x1b\\") });
    await flush();
    expect(screen.read()?.placements.length).toBe(0);
    worker.deliver({ t: "write", id: "a", bytes: place(11) });
    await flush();
    expect(images()).toHaveLength(2);
  });
});

describe.runIf(available)("kitty query answers (SIGO-353)", () => {
  beforeAll(async () => {
    module = await loadVtModule();
  });

  it("posts each kitty answer right after the write that produced it, on both the immediate and the queued path", async () => {
    const worker = await initMemoryWorker();
    worker.deliver({ t: "mount", id: "a", cols: 20, rows: 5, scrollback: 100 });
    const decoder = new TextDecoder();
    const answers = () =>
      worker.posted.flatMap((message) =>
        message.t === "answer" ? [`${message.id}:${decoder.decode(message.data)}`] : [],
      );
    // Small idle write: parsed synchronously, so the answer is posted before any flush.
    worker.deliver({
      t: "write",
      id: "a",
      bytes: encoder.encode("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c"),
    });
    expect(answers()).toEqual(["a:\x1b_Gi=31;OK\x1b\\"]);
    // A large write goes through the backlog: the answer arrives once it is fed, still exactly once.
    const filler = "x".repeat(8 * 1024);
    worker.deliver({
      t: "write",
      id: "a",
      bytes: encoder.encode(`${filler}\x1b_Gi=32,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\`),
    });
    await worker.request((req) => ({ t: "flush", req }));
    expect(answers()).toEqual(["a:\x1b_Gi=31;OK\x1b\\", "a:\x1b_Gi=32;OK\x1b\\"]);
  });
});
