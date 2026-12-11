import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { verifyPrivateEnvironmentSocket } from "./protocol-socket-path.ts";
import {
  INTERNAL_WORKER_ARGUMENT,
  requestWorkerJson,
  workerHealthSchema,
  type WorkerConfig,
  type WorkerHealth,
} from "./worker-transport.ts";

export interface WorkerProcess {
  readonly pid: number;
  readonly path: string;
  readonly executable: string;
  readonly exited: Promise<string>;
  readonly signal: AbortSignal;
  readonly health: WorkerHealth;
  activate(body?: unknown): Promise<void>;
  quiesce(): Promise<void>;
  stop(): Promise<void>;
}

export interface WorkerStartOptions {
  readonly executable: string;
  readonly role: WorkerHealth["role"];
  readonly config: WorkerConfig;
  readonly signal: AbortSignal;
  readonly onMessage: (value: unknown) => void;
}

export async function prepareWorker(options: WorkerStartOptions): Promise<WorkerProcess> {
  options.signal.throwIfAborted();
  const directory = await mkdtemp("/tmp/sigo-worker-");
  const path = join(directory, "worker.sock");
  const child = spawn(
    options.executable,
    [INTERNAL_WORKER_ARGUMENT, options.role, path, JSON.stringify(options.config)],
    { stdio: ["ignore", process.stderr, process.stderr, "ipc"] },
  );
  const lifetime = new AbortController();
  let ready: (() => void) | undefined;
  const announced = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const exited = new Promise<string>((resolve) => {
    const done = (message: string) => {
      lifetime.abort();
      resolve(message);
    };
    child.once("exit", (code, signal) => done(signal ?? String(code)));
    child.on("error", (error) => done(error.message));
  });
  child.on("message", (message: unknown) => {
    if (message === "listening") ready?.();
    else options.onMessage(message);
  });
  let stopped: Promise<void> | undefined;
  function stop(): Promise<void> {
    stopped ??= (async () => {
      if (!lifetime.signal.aborted && child.pid) {
        child.kill("SIGTERM");
        await Promise.race([exited, delay(2_000, undefined, { ref: false })]);
        if (!lifetime.signal.aborted) child.kill("SIGKILL");
      }
      await exited;
      await rm(directory, { recursive: true, force: true });
    })();
    return stopped;
  }
  const prepareSignal = AbortSignal.any([
    lifetime.signal,
    options.signal,
    AbortSignal.timeout(5_000),
  ]);
  try {
    const announcedOrAbort = new Promise<void>((resolve, reject) => {
      if (prepareSignal.aborted) {
        reject(prepareSignal.reason);
        return;
      }
      prepareSignal.addEventListener("abort", () => reject(prepareSignal.reason), { once: true });
      void announced.then(resolve);
    });
    await announcedOrAbort;
    const pid = child.pid;
    if (!pid) throw new Error("Worker process could not start.");
    verifyPrivateEnvironmentSocket(path);
    const health = workerHealthSchema.parse(
      await requestWorkerJson(path, "/health", undefined, prepareSignal),
    );
    if (health.role !== options.role) throw new Error("Unexpected worker role.");
    const command = async (endpoint: string, body?: unknown) => {
      await requestWorkerJson(
        path,
        endpoint,
        body,
        AbortSignal.any([lifetime.signal, options.signal, AbortSignal.timeout(45_000)]),
      );
    };
    return {
      pid,
      path,
      executable: options.executable,
      exited,
      signal: lifetime.signal,
      health,
      activate: (body) => command("/activate", body),
      quiesce: () => command("/quiesce"),
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
