import { z } from "zod";

import { syncRoleSchema } from "./protocol.ts";
import { syncChangeRecordSchema, syncMutateOutputSchema } from "./protocol.ts";
import type { SyncIndexedDbStore } from "./sync-idb.ts";
import { syncMutationRejectionSchema, syncOptimisticOpSchema } from "./sync-outbox.ts";

// Multi-tab coordinator for Sync sessions (ADR-0059, SIGO-650).
// Combines an atomic IndexedDB leader lease with Zod-validated BroadcastChannel messages so
// multiple tabs sharing one IndexedDB stay consistent and only the leader drains the outbox.

export interface SyncBroadcastChannel {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  close(): void;
}

export type SyncBroadcastChannelFactory = (name: string) => SyncBroadcastChannel;

const syncStatusSchema: z.ZodEnum<{
  connecting: "connecting";
  synced: "synced";
  disconnected: "disconnected";
  error: "error";
  "upgrade-required": "upgrade-required";
  "service-behind": "service-behind";
  revoked: "revoked";
  closed: "closed";
}> = z.enum([
  "connecting",
  "synced",
  "disconnected",
  "error",
  "upgrade-required",
  "service-behind",
  "revoked",
  "closed",
]);

export const tabSyncMessageSchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<{ type: z.ZodLiteral<"hello">; senderId: z.ZodString }>,
    z.ZodObject<{
      type: z.ZodLiteral<"leader_state">;
      senderId: z.ZodString;
      status: typeof syncStatusSchema;
      seq: z.ZodNumber;
      scopeKey: z.ZodString;
      role: z.ZodNullable<typeof syncRoleSchema>;
      pendingCount: z.ZodNumber;
    }>,
    z.ZodObject<{ type: z.ZodLiteral<"leader_released">; senderId: z.ZodString }>,
    z.ZodObject<{
      type: z.ZodLiteral<"outbox_enqueued">;
      senderId: z.ZodString;
      mutationId: z.ZodString;
      optimistic: z.ZodArray<typeof syncOptimisticOpSchema>;
      pendingCount: z.ZodNumber;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"outbox_settled">;
      senderId: z.ZodString;
      mutationId: z.ZodString;
      ack: typeof syncMutateOutputSchema;
      mutationType: z.ZodOptional<z.ZodString>;
      pendingCount: z.ZodNumber;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"outbox_rejected">;
      senderId: z.ZodString;
      rejection: typeof syncMutationRejectionSchema;
      pendingCount: z.ZodNumber;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"delta_applied">;
      senderId: z.ZodString;
      seq: z.ZodNumber;
      change: typeof syncChangeRecordSchema;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"snapshot_applied">;
      senderId: z.ZodString;
      seq: z.ZodNumber;
      scopeKey: z.ZodString;
      role: z.ZodNullable<typeof syncRoleSchema>;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"metadata_updated">;
      senderId: z.ZodString;
      scopeKey: z.ZodString;
      role: typeof syncRoleSchema;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"access_revoked">;
      senderId: z.ZodString;
      reason: z.ZodString;
    }>,
  ],
  "type"
> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), senderId: z.string().min(1) }),
  z.object({
    type: z.literal("leader_state"),
    senderId: z.string().min(1),
    status: syncStatusSchema,
    seq: z.number().int().min(0),
    scopeKey: z.string(),
    role: syncRoleSchema.nullable(),
    pendingCount: z.number().int().min(0),
  }),
  z.object({ type: z.literal("leader_released"), senderId: z.string().min(1) }),
  z.object({
    type: z.literal("outbox_enqueued"),
    senderId: z.string().min(1),
    mutationId: z.string().min(1),
    optimistic: z.array(syncOptimisticOpSchema),
    pendingCount: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("outbox_settled"),
    senderId: z.string().min(1),
    mutationId: z.string().min(1),
    ack: syncMutateOutputSchema,
    mutationType: z.string().optional(),
    pendingCount: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("outbox_rejected"),
    senderId: z.string().min(1),
    rejection: syncMutationRejectionSchema,
    pendingCount: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("delta_applied"),
    senderId: z.string().min(1),
    seq: z.number().int().min(0),
    change: syncChangeRecordSchema,
  }),
  z.object({
    type: z.literal("snapshot_applied"),
    senderId: z.string().min(1),
    seq: z.number().int().min(0),
    scopeKey: z.string(),
    role: syncRoleSchema.nullable(),
  }),
  z.object({
    type: z.literal("metadata_updated"),
    senderId: z.string().min(1),
    scopeKey: z.string(),
    role: syncRoleSchema,
  }),
  z.object({
    type: z.literal("access_revoked"),
    senderId: z.string().min(1),
    reason: z.string(),
  }),
]);

export type TabSyncMessage = z.infer<typeof tabSyncMessageSchema>;

export interface SyncTabCoordinator {
  readonly tabId: string;
  start(): Promise<boolean>;
  isLeader(): boolean;
  broadcast(message: TabSyncMessage): void;
  dispose(): Promise<void>;
}

export interface CreateSyncTabCoordinatorOptions {
  readonly channelName: string;
  readonly idbStore: SyncIndexedDbStore;
  readonly broadcastChannelFactory?: SyncBroadcastChannelFactory | null | undefined;
  readonly leaseMs?: number | undefined;
  readonly heartbeatMs?: number | undefined;
  readonly onMessage: (message: TabSyncMessage) => void;
  readonly onLeadershipChange: (isLeader: boolean) => void;
}

const DEFAULT_LEASE_MS = 5_000;
const DEFAULT_HEARTBEAT_MS = 1_500;

function sendOnChannel(channel: SyncBroadcastChannel, message: unknown): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes a single message argument with no targetOrigin.
  channel.postMessage(message);
}

function createDefaultBroadcastChannel(name: string): SyncBroadcastChannel | null {
  if (typeof globalThis.BroadcastChannel === "undefined") return null;
  const channel = new globalThis.BroadcastChannel(name);
  const wrappers = new Map<(event: { readonly data: unknown }) => void, EventListener>();
  return {
    postMessage: (message) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes a single message argument with no targetOrigin.
      channel.postMessage(message);
    },
    addEventListener: (type, listener) => {
      const wrapped: EventListener = (event) => {
        const data: unknown = "data" in event ? Reflect.get(event, "data") : undefined;
        listener({ data });
      };
      wrappers.set(listener, wrapped);
      channel.addEventListener(type, wrapped);
    },
    removeEventListener: (type, listener) => {
      const wrapped = wrappers.get(listener);
      if (wrapped) {
        wrappers.delete(listener);
        channel.removeEventListener(type, wrapped);
      }
    },
    close: () => {
      wrappers.clear();
      channel.close();
    },
  };
}

interface WebLockManagerLike {
  request(
    name: string,
    options: { readonly ifAvailable?: boolean; readonly signal?: AbortSignal },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>;
}

function readNavigatorLocks(): WebLockManagerLike | null {
  const nav: unknown = Reflect.get(globalThis, "navigator");
  if (nav === null || typeof nav !== "object") return null;
  const locks: unknown = Reflect.get(nav, "locks");
  if (locks === null || typeof locks !== "object") return null;
  const requestFn: unknown = Reflect.get(locks, "request");
  if (typeof requestFn !== "function") return null;
  return {
    request(name, options, callback) {
      return Promise.resolve(Reflect.apply(requestFn, locks, [name, options, callback]));
    },
  };
}

/** Creates a multi-tab leader election + state broadcast coordinator backed by Web Locks (when available), IndexedDB lease, and BroadcastChannel. */
export function createSyncTabCoordinator(
  options: CreateSyncTabCoordinatorOptions,
): SyncTabCoordinator {
  const tabId = crypto.randomUUID();
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  const channel: SyncBroadcastChannel | null =
    options.broadcastChannelFactory === null
      ? null
      : options.broadcastChannelFactory
        ? options.broadcastChannelFactory(options.channelName)
        : createDefaultBroadcastChannel(options.channelName);

  // Only use browser Web Locks when using the real browser BroadcastChannel (keeps Node/custom-channel unit tests deterministic).
  const webLocks = options.broadcastChannelFactory === undefined ? readNavigatorLocks() : null;
  const webLockName = `sigo:sync-leader:${options.channelName}`;
  const webLockAbort = new AbortController();
  let releaseHeldWebLock: (() => void) | null = null;
  let holdsWebLock = false;

  let leader = false;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let claiming = false;

  function setLeader(next: boolean): void {
    if (leader === next) return;
    leader = next;
    options.onLeadershipChange(next);
  }

  async function tryClaim(force = false): Promise<boolean> {
    if (disposed || claiming) return leader;
    claiming = true;
    try {
      const won = await options.idbStore.tryAcquireLeader(tabId, leaseMs, force);
      if (disposed) {
        if (won) {
          await options.idbStore.releaseLeader(tabId).catch(() => {
            // Best-effort lease release on concurrent disposal.
          });
        }
        return false;
      }
      setLeader(won);
      return won;
    } catch {
      // Storage that cannot be used at the start is not shared either: this tab syncs for itself.
      if (!disposed && (force || timer === null)) setLeader(true);
      return leader;
    } finally {
      claiming = false;
    }
  }

  function startWebLockElection(): Promise<boolean> {
    if (!webLocks) return tryClaim(false);
    return new Promise<boolean>((resolveStart) => {
      let settled = false;
      const finishStart = (won: boolean) => {
        if (settled) return;
        settled = true;
        resolveStart(won);
      };

      // Probe immediately with `ifAvailable` so a reloaded tab reclaims leadership in 0 ms
      // while a genuine follower tab resolves immediately without blocking startup.
      void webLocks
        .request(webLockName, { ifAvailable: true }, async (lock) => {
          if (!lock || disposed) {
            finishStart(false);
            return;
          }
          holdsWebLock = true;
          const holdPromise = new Promise<void>((resolveRelease) => {
            releaseHeldWebLock = resolveRelease;
          });
          await tryClaim(true);
          finishStart(leader);
          await holdPromise;
          holdsWebLock = false;
          releaseHeldWebLock = null;
        })
        .catch(() => {
          finishStart(false);
        })
        .finally(() => {
          // If we did not win immediately, wait in the browser lock queue so we take over
          // the instant the leader tab closes, reloads, or crashes.
          if (disposed || holdsWebLock) return;
          void webLocks
            .request(webLockName, { signal: webLockAbort.signal }, async () => {
              if (disposed) return;
              holdsWebLock = true;
              const holdPromise = new Promise<void>((resolveRelease) => {
                releaseHeldWebLock = resolveRelease;
              });
              await tryClaim(true);
              await holdPromise;
              holdsWebLock = false;
              releaseHeldWebLock = null;
            })
            .catch(() => {
              // Aborted cleanly on dispose.
            });
        });
    });
  }

  async function tick(): Promise<void> {
    if (disposed) return;
    if (leader) {
      try {
        const renewed = await options.idbStore.renewLeader(tabId, leaseMs);
        if (!disposed && !renewed) {
          setLeader(false);
        }
      } catch {
        // Ignore transient renewal error while DB may be closing on revocation.
      }
    } else if (!webLocks) {
      await tryClaim();
    }
  }

  const handleMessage = (event: { readonly data: unknown }) => {
    if (disposed) return;
    const parsed = tabSyncMessageSchema.safeParse(event.data);
    if (!parsed.success) return;
    if (parsed.data.senderId === tabId) return;
    if (parsed.data.type === "leader_released") {
      if (!leader) {
        void tryClaim();
      }
      return;
    }
    options.onMessage(parsed.data);
  };

  if (channel) {
    channel.addEventListener("message", handleMessage);
  }

  return {
    tabId,
    async start(): Promise<boolean> {
      const won = webLocks ? await startWebLockElection() : await tryClaim();
      if (disposed) return false;
      timer = setInterval(() => {
        void tick();
      }, heartbeatMs);
      if (!won && channel) {
        sendOnChannel(channel, { type: "hello", senderId: tabId });
      }
      return won;
    },
    isLeader(): boolean {
      return leader;
    },
    broadcast(message: TabSyncMessage): void {
      if (disposed || !channel) return;
      try {
        sendOnChannel(channel, message);
      } catch {
        // Ignore postMessage errors if channel is closing.
      }
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      webLockAbort.abort();
      releaseHeldWebLock?.();
      releaseHeldWebLock = null;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      const wasLeader = leader;
      leader = false;
      if (wasLeader) {
        try {
          await options.idbStore.releaseLeader(tabId);
        } catch {
          // Best-effort lease release on disposal.
        }
        try {
          if (channel) {
            sendOnChannel(channel, { type: "leader_released", senderId: tabId });
          }
        } catch {
          // Ignore close errors.
        }
      }
      if (channel) {
        channel.removeEventListener("message", handleMessage);
        channel.close();
      }
    },
  };
}
