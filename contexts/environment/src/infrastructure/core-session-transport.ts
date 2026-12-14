import {
  CoreRpcSession,
  CoreSessionError,
  isCoreFramedModeUnsupported,
  readSessionDirectory,
} from "@sigo/hc-rpc";
import type { CoreAttachedInstance, ObserveCoreOptions } from "@sigo/hc-rpc";
import { z } from "zod";

import { coreMachineSchema } from "../contract.ts";
import type { LocalCoreStatus, MachineTargetStatus } from "../contract.ts";
import type { CoreObservationRoute, CoreObserveOptions } from "./core-session-types.ts";

/** Attach options shared by Observing and active channels: replayed history and the route the attached instance reports. */
export function attachOptions(
  options: CoreObserveOptions | undefined,
  onRoute: ((route: CoreObservationRoute) => void) | undefined,
  route: Omit<CoreObservationRoute, keyof CoreAttachedInstance>,
): Pick<ObserveCoreOptions, "history" | "initialGrid" | "onInstance"> {
  return {
    ...(options?.history && { history: options.history }),
    ...(options?.initialGrid && { initialGrid: options.initialGrid }),
    ...(onRoute && { onInstance: (instance) => onRoute({ ...instance, ...route }) }),
  };
}

/** Subset of the local core's `terminal.list` used by this layer: terminal addresses and configured machines. */
const coreTerminalsSchema: z.ZodType<{ address: string }[]> = z
  .array(z.looseObject({ address: z.string().min(1) }))
  .max(4096);

const freshDirectorySchema: z.ZodObject<{
  terminals: typeof coreTerminalsSchema;
  machines: z.ZodOptional<z.ZodArray<typeof coreMachineSchema>>;
}> = z.object({
  terminals: coreTerminalsSchema,
  machines: z.array(coreMachineSchema).optional(),
});

export function readFreshDirectory(
  path: string,
  coreId: string,
  session: CoreRpcSession | undefined,
  signal: AbortSignal,
  options?: { finished?: boolean },
): Promise<z.infer<typeof freshDirectorySchema>> {
  return withCoreSession(path, coreId, session, signal, async (core) =>
    freshDirectorySchema.parse(
      await readSessionDirectory(core, {
        signal,
        ...(options?.finished !== undefined && { finished: options.finished }),
      }),
    ),
  );
}

export function readCoreTargets(directory: unknown): {
  terminals: { address: string }[];
  machines: NonNullable<z.infer<typeof coreMachineSchema>>[];
} {
  if (typeof directory !== "object" || directory === null) return { terminals: [], machines: [] };
  const rawTerminals = "terminals" in directory ? directory.terminals : undefined;
  const terminals = coreTerminalsSchema.safeParse(rawTerminals);
  const rawMachines = "machines" in directory ? directory.machines : undefined;
  const machines = Array.isArray(rawMachines)
    ? rawMachines.flatMap((value) => {
        const parsed = coreMachineSchema.safeParse(value);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return {
    terminals: terminals.success ? terminals.data : [],
    machines,
  };
}

/**
 * Reuse an open long-lived `CoreRpcSession` for a single control RPC; for non-persistent one-shot probes,
 * establish an ephemeral `CoreRpcSession` on demand and close it immediately afterward (unified on `CoreRpcSession`, no legacy short-connection path).
 */
export async function withCoreSession<T>(
  path: string,
  expectedCoreId: string,
  rpcSession: CoreRpcSession | undefined,
  signal: AbortSignal,
  run: (session: CoreRpcSession) => Promise<T>,
): Promise<T> {
  if (rpcSession && rpcSession.state === "open") {
    return run(rpcSession);
  }
  const ephemeral = await CoreRpcSession.connect(path, {
    expectedCoreId,
    signal,
  });
  try {
    return await run(ephemeral);
  } finally {
    ephemeral.close();
  }
}

export interface ReachableLocal {
  path: string;
  coreId: string;
  coreName: string | null;
  directory: unknown;
  rpcSession?: CoreRpcSession;
  status?: LocalCoreStatus;
  machineStatuses?: ReadonlyMap<string, MachineTargetStatus>;
}

export type AcquireStreamSession = (
  path: string,
  expectedCoreId: string,
  signal: AbortSignal,
) => Promise<CoreRpcSession | undefined>;

interface ManagedStreamEntry {
  readonly path: string;
  readonly coreId: string;
  session: CoreRpcSession | undefined;
  connecting: Promise<CoreRpcSession | undefined> | undefined;
  connectAbort: AbortController | undefined;
}

function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new CoreSessionError("connect", "aborted", { cause: signal.reason }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new CoreSessionError("connect", "aborted", { cause: signal.reason }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Dedicated persistent framed stream session pool (1 stream `CoreRpcSession` per local core socket):
 * multiplexes all `observe` and `active`/`presize` `terminal.attach` channels separately from the control/event session
 * so high-bandwidth terminal output never head-of-line blocks control RPCs while keeping local core Unix sockets at 2.
 */
export class LocalCoreStreamPool {
  readonly #entries = new Map<string, ManagedStreamEntry>();
  #closed = false;

  acquire(
    path: string,
    expectedCoreId: string,
    signal: AbortSignal,
  ): Promise<CoreRpcSession | undefined> {
    if (this.#closed) {
      return Promise.reject(
        new CoreSessionError("stream", "closed", {
          message: "Local core stream session pool is closed.",
        }),
      );
    }
    if (signal.aborted) {
      return Promise.reject(new CoreSessionError("connect", "aborted", { cause: signal.reason }));
    }

    let entry = this.#entries.get(path);
    if (entry && entry.coreId !== expectedCoreId) {
      this.#disposeEntry(path, entry, "Core identity changed on stream session.");
      entry = undefined;
    }

    if (entry?.session && entry.session.state === "open") {
      return Promise.resolve(entry.session);
    }

    if (!entry) {
      entry = {
        path,
        coreId: expectedCoreId,
        session: undefined,
        connecting: undefined,
        connectAbort: undefined,
      };
      this.#entries.set(path, entry);
    }

    let pending = entry.connecting;
    if (!pending) {
      const currentEntry = entry;
      const controller = new AbortController();
      currentEntry.connectAbort = controller;
      const connecting = CoreRpcSession.connect(path, {
        expectedCoreId,
        requireFramed: true,
        signal: controller.signal,
      })
        .then((session) => {
          if (currentEntry.connecting === connecting) {
            currentEntry.connecting = undefined;
            currentEntry.connectAbort = undefined;
          }
          if (this.#closed || this.#entries.get(path) !== currentEntry) {
            session.close("Stream session superseded during connect.");
            throw new CoreSessionError("stream", "closed");
          }
          currentEntry.session = session;
          session.addCloseListener(() => {
            if (currentEntry.session === session) {
              currentEntry.session = undefined;
            }
          });
          return session;
        })
        .catch((error: unknown) => {
          if (currentEntry.connecting === connecting) {
            currentEntry.connecting = undefined;
            currentEntry.connectAbort = undefined;
          }
          if (isCoreFramedModeUnsupported(error)) {
            return undefined;
          }
          throw error;
        });
      currentEntry.connecting = connecting;
      pending = connecting;
    }

    return raceSignal(pending, signal);
  }

  dropPath(path: string, reason: string): void {
    const entry = this.#entries.get(path);
    if (!entry) return;
    this.#disposeEntry(path, entry, reason);
  }

  prune(activePaths: readonly string[]): void {
    const keep = new Set(activePaths);
    for (const [path, entry] of this.#entries) {
      if (keep.has(path)) continue;
      this.#disposeEntry(path, entry, "Core socket removed from active sources.");
    }
  }

  reset(): void {
    for (const [path, entry] of this.#entries) {
      this.#disposeEntry(path, entry, "Core stream sessions reset.");
    }
  }

  close(): void {
    this.#closed = true;
    this.reset();
  }

  #disposeEntry(path: string, entry: ManagedStreamEntry, reason: string): void {
    if (this.#entries.get(path) === entry) {
      this.#entries.delete(path);
    }
    const connectAbort = entry.connectAbort;
    const session = entry.session;
    entry.connectAbort = undefined;
    entry.connecting = undefined;
    entry.session = undefined;
    connectAbort?.abort();
    session?.close(reason);
  }
}
