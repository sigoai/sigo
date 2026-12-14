import {
  decodeDownstreamRecord,
  TerminalRecordReader,
  type DownstreamRecord,
} from "@sigo/terminals/contract";
import { describe, expect, test, vi } from "vitest";

import {
  HIDDEN_FLUSH_MS,
  HIDDEN_SETTLE_MS,
  TerminalOutputScheduler,
} from "../src/terminal-output-scheduler.ts";

const CHUNK = 64 * 1024;
const HIGH_WATER = 1024 * 1024;
const BULK_HIGH_WATER = 64 * 1024;

function createHarness() {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const sends: { byteLength: number; records: DownstreamRecord[] }[] = [];
  let pending = 0;
  let holdAck = false;
  const drainWaiters: (() => void)[] = [];

  const scheduler = new TerminalOutputScheduler({
    send(bytes) {
      const batch = reader.push(bytes);
      records.push(...batch);
      sends.push({ byteLength: bytes.byteLength, records: batch });
      if (holdAck) pending += bytes.byteLength;
      return pending;
    },
    drained() {
      if (pending === 0) return Promise.resolve();
      return new Promise<void>((resolve) => drainWaiters.push(resolve));
    },
    highWaterBytes: HIGH_WATER,
    bulkHighWaterBytes: BULK_HIGH_WATER,
  });

  return {
    scheduler,
    records,
    sends,
    get pending() {
      return pending;
    },
    setPending(next: number) {
      pending = next;
    },
    setHoldAck(next: boolean) {
      holdAck = next;
    },
    drain() {
      pending = 0;
      for (const resolve of drainWaiters.splice(0)) resolve();
    },
    outputHex(mountId: number) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      ).toString("hex");
    },
    outputBytes(mountId: number) {
      return records.reduce(
        (sum, record) =>
          record.kind === "output" && record.mountId === mountId
            ? sum + record.data.byteLength
            : sum,
        0,
      );
    },
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

describe("TerminalOutputScheduler 边界与公平性（SIGO-323）", () => {
  test("刷屏触及高水位期间，聚焦挂载连续到达第 2 个小包进入微批窗时，无需等 drained() 在微批窗结束即发出", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "flood");
      h.scheduler.registerMount(2, "focus");
      h.scheduler.markInteractive(2, false);

      // Enable backpressure and feed 2 x 64 KiB to the flooding mount: the first chunk triggers the 4 ms contention tick; after advancing 5 ms past the tick,
      // the second chunk hits bulkHighWaterBytes and enters blockedByWater=true waiting for drained().
      h.setHoldAck(true);
      void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x41), controller.signal);
      void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x42), controller.signal);
      await vi.advanceTimersByTimeAsync(5);
      expect(h.outputBytes(1)).toBe(CHUNK);
      expect(h.pending).toBeGreaterThanOrEqual(BULK_HIGH_WATER);

      // After the focused mount receives the 1st small packet (interactivePending=true, sent at 0 ms), it receives a 2nd small packet in the same ms (enters 1 ms micro-batch window).
      expect(h.scheduler.push(2, Uint8Array.of(0x61), controller.signal)).toBeUndefined();
      expect(h.outputHex(2)).toBe("61");
      expect(h.scheduler.push(2, Uint8Array.of(0x62), controller.signal)).toBeUndefined();
      expect(h.outputHex(2)).toBe("61");

      // Without calling drain() (flooding mount stays blocked at high water), advance only the 2 ms micro-batch timer: the 2nd focused packet must be sent on time without starvation.
      await vi.advanceTimersByTimeAsync(2);
      expect(h.outputHex(2)).toBe("6162");
      // Flooding mount remains paused at backpressure high water and is not bypassed.
      expect(h.outputBytes(1)).toBe(CHUNK);
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("drained() 兑现到微任务执行之间若有新控制记录累加 pending，不误清零水位也不超发", async () => {
    const h = createHarness();
    const controller = new AbortController();
    h.scheduler.registerMount(1, "solo");
    h.setHoldAck(true);

    // Feed bytes exceeding highWaterBytes (1 MiB) to a single mount to trigger #waitDrain().
    const totalBlocks = 20;
    for (let i = 0; i < totalBlocks; i += 1) {
      void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x30 + i), controller.signal);
    }
    const sentBeforeDrain = h.outputBytes(1);
    expect(sentBeforeDrain).toBeGreaterThanOrEqual(HIGH_WATER);
    expect(sentBeforeDrain).toBeLessThan(totalBlocks * CHUNK);

    // Simulate transport draining first (resolving drained()), then synchronously writing control records exceeding high water before the .then() microtask runs.
    h.drain();
    h.setPending(HIGH_WATER + 16 * 1024);
    h.scheduler.notePending(h.pending);

    await flushMicrotasks();
    // Watermark was not mistakenly cleared: scheduler must not oversend while >1 MiB of pending bytes already exist.
    expect(h.outputBytes(1)).toBe(sentBeforeDrain);

    // Once this subsequent pending batch also drains, the remaining output finishes sending normally.
    h.setHoldAck(false);
    h.drain();
    await flushMicrotasks();
    expect(h.outputBytes(1)).toBe(totalBlocks * CHUNK);
    h.scheduler.dispose();
  });

  test("drain 等待期间聚焦小包插队发送后传输层排空，刷屏挂载仍能正常恢复不卡死", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "flood");
      h.scheduler.registerMount(2, "focus");
      h.scheduler.markInteractive(2, false);
      h.setHoldAck(true);

      void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x41), controller.signal);
      void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x42), controller.signal);
      // Advance past the 4 ms contention tick so the flooding mount actually suspends on #waitDrain().
      await vi.advanceTimersByTimeAsync(5);
      expect(h.outputBytes(1)).toBe(CHUNK);

      // While drain is still pending, the focused small packet cuts in and updates pending.
      expect(h.scheduler.push(2, Uint8Array.of(0x7a), controller.signal)).toBeUndefined();
      expect(h.outputHex(2)).toBe("7a");

      // Once the transport actually drains, the remaining flood chunks should resume sending cleanly without stalling.
      h.setHoldAck(false);
      h.drain();
      await flushMicrotasks();
      expect(h.outputBytes(1)).toBe(2 * CHUNK);
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("中继 budget 模式的 immediate 队列项豁免竞争节拍与 64 KiB 紧凑水位，同时仍遵守总 highWaterBytes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "bg");
      h.scheduler.registerMount(2, "focus");
      // Trigger the focused interactive yield window (16 ms) and multi-mount contention environment.
      h.scheduler.markInteractive(2, true);
      h.setHoldAck(true);

      // Push 3 x 64 KiB with immediate: true on an unfocused mount: must bypass the 16 ms yield, 4 ms tick, and 64 KiB bulk watermark, sending all synchronously.
      for (let i = 0; i < 3; i += 1) {
        expect(
          h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x50 + i), controller.signal, {
            immediate: true,
          }),
        ).toBeUndefined();
      }
      expect(h.outputBytes(1)).toBe(3 * CHUNK);

      // Keep pushing immediate: true chunks until exceeding total highWaterBytes (1 MiB): must still obey total high-water backpressure.
      for (let i = 0; i < 18; i += 1) {
        void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x60 + i), controller.signal, {
          immediate: true,
        });
      }
      const sentAtCap = h.outputBytes(1);
      expect(sentAtCap).toBeGreaterThanOrEqual(HIGH_WATER);
      expect(sentAtCap).toBeLessThan(21 * CHUNK);

      // Remaining data is all sent after drain.
      h.setHoldAck(false);
      h.drain();
      await flushMicrotasks();
      expect(h.outputBytes(1)).toBe(21 * CHUNK);
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("passive visible take (yieldBulk=false) on a flooding sibling pane never steals focus from an interactive terminal", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "neighbor-flood");
      h.scheduler.registerMount(2, "interactive-echo");

      // User types in mount 2, claiming interactive focus.
      h.scheduler.markInteractive(2, true);
      // Advance past the 16 ms interactive yield window so only focus ownership determines competing throttling.
      await vi.advanceTimersByTimeAsync(20);

      // Visible sibling mount 1 performs a passive layout/display-move take (`yieldBulk = false`).
      h.scheduler.markInteractive(1, false);
      h.setHoldAck(true);

      // Push 4 x 64 KiB chunks on mount 1: because mount 2 still owns focus, mount 1 must be treated as a competing bulk stream
      // (capped at 1 x 64 KiB chunk per 4 ms tick and 64 KiB bulkHighWaterBytes, NOT 1 MiB highWaterBytes).
      for (let i = 0; i < 4; i += 1) {
        void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x41 + i), controller.signal);
      }
      expect(h.outputBytes(1)).toBe(CHUNK);

      // Meanwhile, an echo byte on focused mount 2 bypasses bulk backpressure and flushes in 0 ms.
      expect(h.scheduler.push(2, Uint8Array.of(0x78), controller.signal)).toBeUndefined();
      expect(h.outputHex(2)).toBe("78");

      // Once mount 2 hides and clears focus, a passive take on mount 3 seeds focus cleanly.
      h.scheduler.clearFocus(2);
      h.scheduler.registerMount(3, "next-tab-pane");
      h.scheduler.markInteractive(3, false);
      expect(h.scheduler.push(3, Uint8Array.of(0x79), controller.signal)).toBeUndefined();
      expect(h.outputHex(3)).toBe("79");
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a small focused echo does not prematurely cancel the 16 ms interactive yield window for competing bulk streams", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "flood");
      h.scheduler.registerMount(2, "focus");
      h.scheduler.markInteractive(2, true);

      // Push competing bulk backlog during the 16 ms interactive yield window: must stay held.
      void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x41), controller.signal);
      expect(h.outputBytes(1)).toBe(0);

      // Focused terminal echoes a small keystroke reply 1 ms later: echo flushes immediately,
      // while competing bulk stays yielded until the 16 ms interactive window completes.
      await vi.advanceTimersByTimeAsync(1);
      expect(h.scheduler.push(2, Uint8Array.of(0x61), controller.signal)).toBeUndefined();
      expect(h.outputHex(2)).toBe("61");
      expect(h.outputBytes(1)).toBe(0);

      // Once the 16 ms interactive yield window elapses, competing bulk resumes cleanly.
      await vi.advanceTimersByTimeAsync(16);
      expect(h.outputBytes(1)).toBe(CHUNK);
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

// Hidden mounts (SIGO-524 follow-up C1): a hidden agent's 10 Hz spinner title costs one record per tick across Host daemon, the
// renderer channel worker, and the parser worker. Hidden output coalesces for HIDDEN_FLUSH_MS and flushes at once when shown.
describe("TerminalOutputScheduler hidden mounts", () => {
  const spinner = (index: number) => Uint8Array.of(0x1b, 0x5d, 0x30, 0x3b, 0x61 + index, 0x07);

  test("coalesces hidden output into one record per window, byte-exact and in order", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "agent");
      h.scheduler.registerMount(2, "foreground");
      h.scheduler.setHidden(1, true);
      for (let tick = 0; tick < 4; tick += 1) {
        void h.scheduler.push(1, spinner(tick), controller.signal);
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(h.outputBytes(1)).toBe(0);
      await vi.advanceTimersByTimeAsync(HIDDEN_FLUSH_MS);
      const outputs = h.records.filter((record) => record.kind === "output");
      expect(outputs).toHaveLength(1);
      expect(h.outputHex(1)).toBe(
        Buffer.concat([0, 1, 2, 3].map((tick) => Buffer.from(spinner(tick)))).toString("hex"),
      );
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not hold visible output while a hidden mount coalesces", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "agent");
      h.scheduler.registerMount(2, "foreground");
      h.scheduler.setHidden(1, true);
      void h.scheduler.push(1, spinner(0), controller.signal);
      void h.scheduler.push(2, Uint8Array.of(0x78), controller.signal);
      await vi.advanceTimersByTimeAsync(5);
      expect(h.outputHex(2)).toBe("78");
      expect(h.outputBytes(1)).toBe(0);
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("flushes held output as soon as the mount is shown", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "agent");
      h.scheduler.setHidden(1, true);
      void h.scheduler.push(1, spinner(0), controller.signal);
      void h.scheduler.push(1, spinner(1), controller.signal);
      await vi.advanceTimersByTimeAsync(10);
      expect(h.outputBytes(1)).toBe(0);
      h.scheduler.setHidden(1, false);
      expect(h.outputBytes(1)).toBe(12);
      // Shown again: later output flushes on the normal micro-batch window.
      void h.scheduler.push(1, spinner(2), controller.signal);
      await vi.advanceTimersByTimeAsync(5);
      expect(h.outputBytes(1)).toBe(18);
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("sends a hidden backlog of a full chunk without waiting for the window", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "agent");
      h.scheduler.setHidden(1, true);
      void h.scheduler.push(1, new Uint8Array(CHUNK).fill(0x41), controller.signal);
      await vi.advanceTimersByTimeAsync(5);
      expect(h.outputBytes(1)).toBe(CHUNK);
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("TerminalOutputScheduler hidden mounts after a size change", () => {
  test("does not hold the redraw that follows a size change, then coalesces again", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const h = createHarness();
      const controller = new AbortController();
      h.scheduler.registerMount(1, "agent");
      h.scheduler.setHidden(1, true);
      h.scheduler.settle(1);
      void h.scheduler.push(1, Uint8Array.of(0x61), controller.signal);
      await vi.advanceTimersByTimeAsync(5);
      expect(h.outputHex(1)).toBe("61");
      await vi.advanceTimersByTimeAsync(HIDDEN_SETTLE_MS);
      void h.scheduler.push(1, Uint8Array.of(0x62), controller.signal);
      await vi.advanceTimersByTimeAsync(5);
      expect(h.outputHex(1)).toBe("61");
      await vi.advanceTimersByTimeAsync(HIDDEN_FLUSH_MS);
      expect(h.outputHex(1)).toBe("6162");
      h.scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
