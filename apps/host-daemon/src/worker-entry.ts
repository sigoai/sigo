import { dirname } from "node:path";

import { ensurePrivateSocketDirectory } from "./protocol-socket-path.ts";
import type { RuntimeWorkerOptions } from "./runtime-worker.ts";
import { INTERNAL_WORKER_ARGUMENT, workerConfigSchema } from "./worker-transport.ts";

export async function maybeRunHostWorker(
  args: readonly string[],
  options: RuntimeWorkerOptions & {
    readonly version: string;
    readonly startReplica?: (
      stateDirectory: string,
    ) => Promise<{ stop(): Promise<void> } | undefined>;
  },
): Promise<boolean> {
  if (args[0] !== INTERNAL_WORKER_ARGUMENT) return false;
  const [, role, socketPath, config] = args;
  if (!process.connected || !socketPath || !config || args.length !== 4)
    throw new Error("The Host daemon worker requires a supervisor.");
  ensurePrivateSocketDirectory(dirname(socketPath));
  const parsed = workerConfigSchema.parse(JSON.parse(config));
  // Each worker process only needs the dependencies of its own role.
  if (role === "runtime") {
    const { runRuntimeWorker } = await import("./runtime-worker.ts");
    await runRuntimeWorker(socketPath, parsed, options);
  } else if (role === "access") {
    const { runAccessWorker } = await import("./access-worker.ts");
    await runAccessWorker(socketPath, parsed);
  } else if (role === "relay") {
    const { runRelayWorker } = await import("./relay-worker.ts");
    await runRelayWorker(socketPath, parsed);
  } else if (role === "replica" && options.startReplica) {
    const [{ runAuxiliaryWorker }, { checkReplicaStorage }] = await Promise.all([
      import("./auxiliary-worker.ts"),
      import("./workspace-replica-store.ts"),
    ]);
    const start = options.startReplica;
    let replica: Awaited<ReturnType<typeof start>>;
    await runAuxiliaryWorker(socketPath, {
      role: "replica",
      storage: checkReplicaStorage(options.openBotStore),
      async activate() {
        replica ??= await start(parsed.stateDirectory);
        if (!replica) throw new Error("Workspace replica credential storage is unavailable.");
      },
      async quiesce() {
        await replica?.stop();
        replica = undefined;
      },
    });
  } else if (role === "streams" && parsed.streams) {
    const { runStreamsWorker } = await import("./streams-worker.ts");
    await runStreamsWorker(socketPath, parsed.streams, options.version);
  } else throw new Error("Unknown Host daemon worker role.");
  return true;
}
