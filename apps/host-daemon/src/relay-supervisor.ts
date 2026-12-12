import { setTimeout as delay } from "node:timers/promises";

import {
  hostDaemonDiagnosticsSchema,
  type HostDaemonDiagnostics,
} from "@sigo/environment/contract";
import { z } from "zod";

import type { RelayWorkerActivation } from "./relay-worker.ts";
import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import { requestWorkerJson, type WorkerConfig } from "./worker-transport.ts";

const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), epoch: z.number().int().positive() }),
  z.object({ type: z.literal("frame"), epoch: z.number().int().positive(), frame: z.string() }),
]);

export interface RelaySupervisor {
  start(): Promise<void>;
  refresh(): void;
  connectionStatus(): Promise<HostDaemonDiagnostics["relay"]>;
  stop(): Promise<void>;
}

interface RelaySupervisorOptions {
  readonly executable: string;
  readonly config: WorkerConfig;
  readonly activation: () => RelayWorkerActivation;
  readonly log: (message: string) => void;
  readonly onReady: (send: (frame: string) => void) => void;
  readonly onFrame: (frame: string, send: (frame: string) => void) => boolean;
}

export function createRelaySupervisor(options: RelaySupervisorOptions): RelaySupervisor {
  const lifetime = new AbortController();
  let active: WorkerProcess | undefined;
  let transition = Promise.resolve();

  function enqueue(run: () => Promise<void>) {
    const pending = transition.then(() => {
      if (!lifetime.signal.aborted) return run();
    });
    transition = pending.catch(() => undefined);
    return pending;
  }

  async function start() {
    let candidate: WorkerProcess | undefined;
    candidate = await prepareWorker({
      executable: options.executable,
      role: "relay",
      config: options.config,
      signal: lifetime.signal,
      onMessage(message) {
        const process = candidate;
        const parsed = event.safeParse(message);
        if (!process || active !== process || !parsed.success || lifetime.signal.aborted) return;
        const { data } = parsed;
        const send = (frame: string) => {
          if (active !== process || process.signal.aborted) return;
          void requestWorkerJson(process.path, "/send", { frame, epoch: data.epoch }).catch(
            () => undefined,
          );
        };
        if (data.type === "ready") options.onReady(send);
        else options.onFrame(data.frame, send);
      },
    });
    active = candidate;
    try {
      await candidate.activate(options.activation());
    } catch (error) {
      await candidate.stop();
      active = undefined;
      throw error;
    }
    options.log(`Relay worker active (pid ${candidate.pid}).`);
    void candidate.exited.then((reason) => {
      if (active !== candidate || lifetime.signal.aborted) return;
      active = undefined;
      options.log(`Relay worker exited (${reason}); restarting.`);
      void enqueue(async () => {
        await candidate.stop();
        while (!lifetime.signal.aborted) {
          await delay(250, undefined, { signal: lifetime.signal });
          try {
            await start();
            return;
          } catch {
            options.log("Relay worker restart failed; retrying.");
            await delay(750, undefined, { signal: lifetime.signal });
          }
        }
      }).catch(() => undefined);
    });
  }

  return {
    start: () => enqueue(start),
    refresh() {
      void enqueue(async () => {
        await active?.activate(options.activation());
      }).catch((error: unknown) => {
        options.log(`Could not refresh the Relay worker: ${String(error)}`);
      });
    },
    async connectionStatus() {
      const current = active;
      if (!current || current.signal.aborted) return "disconnected";
      try {
        const { status } = z
          .object({ status: hostDaemonDiagnosticsSchema.shape.relay })
          .parse(
            await requestWorkerJson(
              current.path,
              "/diagnostics",
              undefined,
              AbortSignal.timeout(450),
            ),
          );
        return active === current && !current.signal.aborted ? status : "disconnected";
      } catch {
        return active === current && !current.signal.aborted ? "unknown" : "disconnected";
      }
    },
    async stop() {
      lifetime.abort();
      await transition;
      await active?.stop();
    },
  };
}
