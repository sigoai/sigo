import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import type { WorkerConfig } from "./worker-transport.ts";

interface ReplicaSupervisorOptions {
  readonly config: WorkerConfig;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
  readonly onExit: (process: WorkerProcess) => void;
}

export interface WorkspaceReplicaSupervisor {
  prepare(executable: string): Promise<WorkerProcess>;
  stop(): Promise<void>;
  readonly current: WorkerProcess | undefined;
  publish(process: WorkerProcess): void;
}

export function createReplicaSupervisor(
  options: ReplicaSupervisorOptions,
): WorkspaceReplicaSupervisor {
  let active: WorkerProcess | undefined;
  let storage: string | undefined;

  return {
    async prepare(executable) {
      const process = await prepareWorker({
        executable,
        config: options.config,
        role: "replica",
        signal: options.signal,
        onMessage() {
          // The replica serves its own stable Unix socket once activated.
        },
      });
      if (
        !process.health.storage ||
        (storage !== undefined && process.health.storage !== storage)
      ) {
        await process.stop();
        throw new Error(
          "The Replica schema changed and requires a new installed service executable.",
        );
      }
      return process;
    },
    get current() {
      return active;
    },
    publish(process) {
      active = process;
      storage = process.health.storage;
      options.log(`Replica worker active (pid ${process.pid}).`);
      void process.exited.then((reason) => {
        if (active !== process || options.signal.aborted) return;
        active = undefined;
        options.log(`Replica worker exited (${reason}); restarting.`);
        options.onExit(process);
      });
    },
    async stop() {
      await active?.stop();
    },
  };
}
