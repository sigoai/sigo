import { setTimeout as delay } from "node:timers/promises";

import { RELAY_PREVIEW_RESPONSE } from "@sigo/cloud-environments/contract";
import {
  hostDaemonDiagnosticsSchema,
  type HostDaemonDiagnostics,
} from "@sigo/environment/contract";
import type { Carrier } from "@sigo/secure-channel";
import { z } from "zod";

import { listenRelayChannelBridge } from "./relay-channel-bridge.ts";
import type { RelayWorkerActivation } from "./relay-worker.ts";
import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import { requestWorkerJson, type WorkerConfig } from "./worker-transport.ts";

const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), epoch: z.number().int().positive() }),
  z.object({ type: z.literal("frame"), epoch: z.number().int().positive(), frame: z.string() }),
]);
type RelayEvent = z.infer<typeof event>;
const standbyStatus = z.object({ status: z.enum(["unconfigured", "unsupported", "prepared"]) });
const maxBufferedFrames = 128;
const maxBufferedBytes = 2 * 1024 * 1024;

interface RelayProcess {
  readonly worker: WorkerProcess;
  readonly bridge?: Awaited<ReturnType<typeof listenRelayChannelBridge>>;
  readonly buffered: RelayEvent[];
  bufferedBytes: number;
  overflow: boolean;
  readyEpoch?: number;
}

export interface PreparedRelay {
  commit(): Promise<void>;
  assertReady(): void;
  publish(): void;
  rollback(): Promise<void>;
  retire(): Promise<void>;
}

export class RelayUnavailable extends Error {}

export interface RelaySupervisor {
  start(): Promise<void>;
  refresh(): void;
  prepare(executable: string): Promise<PreparedRelay | undefined>;
  connectionStatus(): Promise<HostDaemonDiagnostics["relay"]>;
  stop(): Promise<void>;
}

interface RelaySupervisorOptions {
  readonly executable: string;
  readonly config: WorkerConfig;
  readonly activation: () => RelayWorkerActivation;
  readonly acceptChannel?: (carrier: Carrier, signal: AbortSignal) => Promise<void>;
  readonly log: (message: string) => void;
  readonly onReady: (send: (frame: string) => void) => void;
  readonly onFrame: (frame: string, send: (frame: string) => void) => boolean;
}

export function createRelaySupervisor(options: RelaySupervisorOptions): RelaySupervisor {
  const lifetime = new AbortController();
  let active: RelayProcess | undefined;
  let transition = Promise.resolve();
  let configuration = 0;

  function enqueue(run: () => Promise<void>) {
    const pending = transition.then(() => {
      if (!lifetime.signal.aborted) return run();
    });
    transition = pending.catch(() => undefined);
    return pending;
  }

  function dispatch(process: RelayProcess, data: RelayEvent) {
    const worker = process.worker;
    const send = (frame: string) => {
      if (worker.signal.aborted) return;
      if (active !== process && !frame.startsWith(RELAY_PREVIEW_RESPONSE)) return;
      void requestWorkerJson(worker.path, "/send", { frame, epoch: data.epoch }).catch(
        () => undefined,
      );
    };
    if (data.type === "ready") {
      process.readyEpoch = data.epoch;
      options.onReady(send);
    } else options.onFrame(data.frame, send);
  }

  async function spawn(executable: string): Promise<RelayProcess> {
    let candidate: RelayProcess | undefined;
    const worker = await prepareWorker({
      executable,
      role: "relay",
      config: options.config,
      signal: lifetime.signal,
      onMessage(message) {
        const process = candidate;
        const parsed = event.safeParse(message);
        if (!process || !parsed.success || lifetime.signal.aborted) return;
        const { data } = parsed;
        if (active === process) {
          dispatch(process, data);
          return;
        }
        process.bufferedBytes += data.type === "frame" ? Buffer.byteLength(data.frame) : 0;
        if (
          process.buffered.length >= maxBufferedFrames ||
          process.bufferedBytes > maxBufferedBytes
        )
          process.overflow = true;
        else process.buffered.push(data);
      },
    });
    try {
      const bridge =
        options.acceptChannel &&
        (await listenRelayChannelBridge(
          options.acceptChannel,
          AbortSignal.any([lifetime.signal, worker.signal]),
        ));
      candidate = {
        worker,
        buffered: [],
        bufferedBytes: 0,
        overflow: false,
        ...(bridge && { bridge }),
      };
      return candidate;
    } catch (error) {
      await worker.stop();
      throw error;
    }
  }

  function activation(process: RelayProcess): RelayWorkerActivation {
    return {
      ...options.activation(),
      ...(process.bridge && { channelBridge: process.bridge.address }),
    };
  }

  function publish(candidate: RelayProcess) {
    active = candidate;
    candidate.bridge?.publish();
    options.log(`Relay worker active (pid ${candidate.worker.pid}).`);
    for (const data of candidate.buffered.splice(0)) dispatch(candidate, data);
    candidate.bufferedBytes = 0;
  }

  function monitor(candidate: RelayProcess) {
    const { worker } = candidate;
    void worker.exited.then((reason) => {
      if (active !== candidate || lifetime.signal.aborted) return;
      active = undefined;
      options.log(`Relay worker exited (${reason}); restarting.`);
      void enqueue(async () => {
        await worker.stop();
        while (!lifetime.signal.aborted) {
          await delay(250, undefined, { signal: lifetime.signal });
          try {
            await start(worker.executable);
            return;
          } catch {
            options.log("Relay worker restart failed; retrying.");
            await delay(750, undefined, { signal: lifetime.signal });
          }
        }
      }).catch(() => undefined);
    });
  }

  async function start(executable: string) {
    const candidate = await spawn(executable);
    try {
      await candidate.worker.activate(activation(candidate));
      publish(candidate);
      monitor(candidate);
    } catch (error) {
      if (active === candidate) active = undefined;
      await candidate.worker.stop();
      throw error;
    }
  }

  async function prepare(executable: string): Promise<PreparedRelay | undefined> {
    await transition;
    lifetime.signal.throwIfAborted();
    if (!active) throw new RelayUnavailable("The Relay worker is restarting.");
    const previous: RelayProcess = active;
    if (previous.worker.executable === executable) return;
    const revision = configuration;
    function assertServing() {
      lifetime.signal.throwIfAborted();
      if (active !== previous || previous.worker.signal.aborted || configuration !== revision)
        throw new RelayUnavailable("The serving Relay generation changed during preparation.");
    }
    const candidate = await spawn(executable).catch((error: unknown) => {
      assertServing();
      throw error;
    });
    const { worker } = candidate;
    let committed = false;
    function assertCurrent() {
      assertServing();
      worker.signal.throwIfAborted();
      if (candidate.overflow) throw new Error("The candidate Relay control buffer filled.");
    }
    try {
      await worker.activate({ ...activation(candidate), standby: true });
      assertCurrent();
      const { status } = standbyStatus.parse(
        await requestWorkerJson(worker.path, "/standby-status"),
      );
      assertCurrent();
      if (status === "unsupported") {
        options.log(
          "Relay standby is unavailable on this Service. Keeping the current Relay worker.",
        );
        await worker.stop();
        return;
      }
    } catch (error) {
      try {
        assertServing();
      } finally {
        await worker.stop();
      }
      throw error;
    }
    return {
      async commit() {
        assertCurrent();
        try {
          await requestWorkerJson(
            worker.path,
            "/commit",
            undefined,
            AbortSignal.any([lifetime.signal, worker.signal, AbortSignal.timeout(5_000)]),
          );
        } catch (error) {
          assertServing();
          throw error;
        }
        assertCurrent();
        committed = true;
      },
      assertReady() {
        assertCurrent();
        if (!committed) throw new Error("The candidate Relay worker has not committed.");
      },
      publish() {
        publish(candidate);
      },
      rollback: () => worker.stop(),
      async retire() {
        try {
          await enqueue(async () => {
            try {
              await requestWorkerJson(
                worker.path,
                "/publish",
                undefined,
                AbortSignal.any([lifetime.signal, worker.signal, AbortSignal.timeout(2_000)]),
              );
            } catch {
              if (lifetime.signal.aborted) return;
              active = previous;
              options.log(
                "Relay lost its committed connection before retirement. Restoring the previous worker.",
              );
              await worker.stop();
              if (previous.worker.signal.aborted && active === previous) {
                active = undefined;
                await start(previous.worker.executable);
              } else if (active === previous && previous.readyEpoch) {
                dispatch(previous, { type: "ready", epoch: previous.readyEpoch });
              }
              return;
            }
            monitor(candidate);
            // Allow already admitted tunnel requests to finish once new traffic has moved.
            await delay(250, undefined, { signal: lifetime.signal }).catch(() => undefined);
            await previous.worker.stop();
          });
        } finally {
          if (lifetime.signal.aborted) {
            await Promise.allSettled([worker.stop(), previous.worker.stop()]);
          }
        }
      },
    };
  }

  return {
    start: () => enqueue(() => start(options.executable)),
    prepare,
    refresh() {
      configuration++;
      void enqueue(async () => {
        if (active) await active.worker.activate(activation(active));
      }).catch((error: unknown) => {
        options.log(`Could not refresh the Relay worker: ${String(error)}`);
      });
    },
    async connectionStatus() {
      const current = active;
      if (!current || current.worker.signal.aborted) return "disconnected";
      try {
        const { status } = z
          .object({ status: hostDaemonDiagnosticsSchema.shape.relay })
          .parse(
            await requestWorkerJson(
              current.worker.path,
              "/diagnostics",
              undefined,
              AbortSignal.timeout(450),
            ),
          );
        return active === current && !current.worker.signal.aborted ? status : "disconnected";
      } catch {
        return active === current && !current.worker.signal.aborted ? "unknown" : "disconnected";
      }
    },
    async stop() {
      lifetime.abort();
      await transition;
      await active?.worker.stop();
    },
  };
}
