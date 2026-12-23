// Times the first composited frame that shows the magenta startup marker (`desktop-driver watch-marker`).
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { z } from "zod";

import { ensureDesktopDriverBinary } from "./native-driver.ts";

const watchEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("ready") }),
  z.object({ event: z.literal("clock"), uptimeNs: z.number() }),
  z.object({ event: z.literal("marker"), display: z.number(), uptimeNs: z.number() }),
]);
type WatchEvent = z.infer<typeof watchEventSchema>;

const READY_TIMEOUT_MS = 15_000;
const CLOCK_SAMPLES = 20;

export interface MarkerWatch {
  /** `performance.now()` time at which the marker was composited. */
  markerShownAt(timeoutMs: number): Promise<number>;
  stop(): void;
}

/** Start watching every display. Resolves once each one is captured and shows no marker. */
export async function startMarkerWatch(): Promise<MarkerWatch> {
  const child = spawn(ensureDesktopDriverBinary(), ["watch-marker"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const received: WatchEvent[] = [];
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  createInterface({ input: child.stdout }).on("line", (line) => {
    received.push(watchEventSchema.parse(JSON.parse(line) as unknown));
    notify();
  });
  child.once("exit", notify);

  /** Remove and return the first event of a kind, waiting for it when needed. */
  function take<K extends WatchEvent["event"]>(
    kind: K,
    timeoutMs: number,
  ): Promise<Extract<WatchEvent, { event: K }>> {
    return new Promise((resolveEvent, rejectEvent) => {
      const settle = (finish: () => void): void => {
        clearTimeout(timer);
        listeners.delete(check);
        finish();
      };
      const check = (): void => {
        const index = received.findIndex((event) => event.event === kind);
        const event = received[index];
        if (event) {
          received.splice(index, 1);
          settle(() => resolveEvent(event as Extract<WatchEvent, { event: K }>));
        } else if (child.exitCode !== null) {
          settle(() => rejectEvent(new Error(`watch-marker exited with code ${child.exitCode}.`)));
        }
      };
      const timer = setTimeout(
        () => settle(() => rejectEvent(new Error(`watch-marker sent no "${kind}" event in time.`))),
        timeoutMs,
      );
      listeners.add(check);
      check();
    });
  }

  try {
    await take("ready", READY_TIMEOUT_MS);
    // Map the driver's uptime clock onto performance.now(), keeping the tightest round trip.
    let bestRoundTrip = Number.POSITIVE_INFINITY;
    let offsetMs = 0;
    for (let i = 0; i < CLOCK_SAMPLES; i += 1) {
      const sent = performance.now();
      child.stdin.write("\n");
      const clock = await take("clock", READY_TIMEOUT_MS);
      const roundTrip = performance.now() - sent;
      if (roundTrip < bestRoundTrip) {
        bestRoundTrip = roundTrip;
        offsetMs = sent + roundTrip / 2 - clock.uptimeNs / 1e6;
      }
    }
    return {
      markerShownAt: async (timeoutMs) =>
        (await take("marker", timeoutMs)).uptimeNs / 1e6 + offsetMs,
      stop: () => child.stdin.end(),
    };
  } catch (error) {
    child.stdin.end();
    throw error;
  }
}
