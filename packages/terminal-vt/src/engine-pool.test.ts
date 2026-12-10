import { describe, expect, it } from "vitest";

import {
  HIGH_THROUGHPUT_BYTES_PER_SECOND,
  MAX_PARSER_WORKERS,
  MOUNTS_PER_WORKER_LIMIT,
  createTerminalEngine,
  type WorkerPort,
} from "./engine.ts";
import type { ToWorker } from "./protocol.ts";

/** Smallest valid wasm module (magic + version): the fake workers never instantiate it. */
const EMPTY_MODULE = new WebAssembly.Module(Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0, 0, 0));

// Elastic parser worker pool (ADR-0049 decision 5): fake worker ports record which worker each mount lands on; no wasm needed.
interface FakeWorker {
  readonly messages: ToWorker[];
  terminated: boolean;
}

function pool(now: () => number = () => 0) {
  const workers: FakeWorker[] = [];
  const engine = createTerminalEngine({
    module: EMPTY_MODULE,
    now,
    spawn(): WorkerPort {
      const worker: FakeWorker = { messages: [], terminated: false };
      workers.push(worker);
      return {
        postMessage: (message) => worker.messages.push(message),
        listen: () => {},
        terminate: () => {
          worker.terminated = true;
        },
      };
    },
  });
  const mountedOn = (id: string) =>
    workers.findIndex((worker) =>
      worker.messages.some((message) => message.t === "mount" && message.id === id),
    );
  return { engine, workers, mountedOn };
}

describe("elastic parser worker pool", () => {
  it("runs one parser worker for up to 32 mounted terminals", () => {
    const { engine, workers } = pool();
    expect(workers).toHaveLength(1);
    for (let index = 0; index < MOUNTS_PER_WORKER_LIMIT; index += 1)
      engine.mount(`t${index}`, { cols: 80, rows: 24 });
    expect(MOUNTS_PER_WORKER_LIMIT).toBe(32);
    expect(workers).toHaveLength(1);
    expect(engine.workers).toBe(1);
  });

  it("adds a second worker for the 33rd terminal, balances new mounts onto it, and never exceeds two", () => {
    const { engine, workers, mountedOn } = pool();
    for (let index = 0; index < 33; index += 1) engine.mount(`t${index}`, { cols: 80, rows: 24 });
    expect(workers).toHaveLength(2);
    expect(mountedOn("t32")).toBe(1);
    for (let index = 33; index < 120; index += 1) engine.mount(`t${index}`, { cols: 80, rows: 24 });
    expect(MAX_PARSER_WORKERS).toBe(2);
    expect(workers).toHaveLength(2);
    const counts = [0, 1].map(
      (slot) => workers[slot]?.messages.filter((message) => message.t === "mount").length ?? 0,
    );
    expect(Math.abs((counts[0] ?? 0) - (counts[1] ?? 0))).toBeLessThanOrEqual(1);
  });

  it("adds a second worker under sustained high-throughput output but not for a single burst", () => {
    let time = 0;
    const { engine, workers, mountedOn } = pool(() => time);
    engine.mount("flood", { cols: 80, rows: 24 });
    const second = new Uint8Array(HIGH_THROUGHPUT_BYTES_PER_SECOND);

    // One busy second followed by quiet: a burst, not sustained load.
    engine.write("flood", second);
    time = 1_000;
    engine.write("flood", new Uint8Array(1));
    time = 2_000;
    engine.write("flood", new Uint8Array(1));
    expect(workers).toHaveLength(1);

    // Two consecutive seconds at the threshold rate.
    for (let step = 0; step < 3; step += 1) {
      engine.write("flood", second);
      time += 1_000;
    }
    engine.write("flood", new Uint8Array(1));
    expect(workers).toHaveLength(2);

    engine.mount("next", { cols: 80, rows: 24 });
    expect(mountedOn("next")).toBe(1);
  });

  it("keeps an explicitly requested worker count within 1 to 2", () => {
    const spawned: number[] = [];
    for (const requested of [0, 1, 2, 4]) {
      let count = 0;
      createTerminalEngine({
        module: EMPTY_MODULE,
        workers: requested,
        spawn: () => {
          count += 1;
          return { postMessage: () => {}, listen: () => {}, terminate: () => {} };
        },
      }).dispose();
      spawned.push(count);
    }
    expect(spawned).toEqual([1, 1, 2, 2]);
  });
});
