import {
  CloudEnvironmentController,
  getCloudUsage,
  recordRuntimeUsage,
  updateCloudEnvironmentMirror,
  type AlarmSchedulerPort,
  type CloudEnvironmentStatus,
  type CloudHeartbeatResult,
  type CloudWakeResult,
  type ContainerBackupResult,
  type ContainerMachinePort,
  type ContainerStartInput,
  type ContainerStartResult,
  type DirectoryBackupPort,
  type RuntimeMeterPort,
} from "@sigo/cloud-environments/server";
import { openDurableObjectSqliteStore, type DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import { DurableObject } from "cloudflare:workers";

import { openDatabase } from "./database.ts";

export interface CloudEnvironmentBindings {
  DB: D1Database;
  CLOUD_STORAGE: R2Bucket;
}

const IDENTITY_ENVIRONMENT_KEY = "cloud:identity:environmentId";
const IDENTITY_ACCOUNT_KEY = "cloud:identity:accountId";
const SIMULATED_INSTANCE_KEY = "cloud:sim:instanceId";
const SIMULATED_RESTORED_KEY = "cloud:sim:restoredBackupKey";
const SIMULATED_START_COUNT_KEY = "cloud:sim:startCount";
const SIMULATED_BACKUP_PAYLOAD_KEY = "cloud:sim:backupPayload";

interface CloudflareContainerLike {
  readonly running: boolean;
  start(): void | Promise<void>;
  destroy(error?: unknown): Promise<void>;
  exportBackup?(): Promise<Uint8Array>;
  restoreBackup?(payload: Uint8Array): Promise<void>;
  fetch?(request: Request): Promise<Response>;
}

function readCloudflareContainer(ctx: DurableObjectState): CloudflareContainerLike | undefined {
  if (!("container" in ctx)) return undefined;
  const candidate: unknown = ctx.container;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "running" in candidate &&
    "start" in candidate &&
    "destroy" in candidate &&
    typeof candidate.running === "boolean" &&
    typeof candidate.start === "function" &&
    typeof candidate.destroy === "function"
  ) {
    const startFn = candidate.start;
    const destroyFn = candidate.destroy;
    const exportBackupFn =
      "exportBackup" in candidate && typeof candidate.exportBackup === "function"
        ? candidate.exportBackup
        : undefined;
    const restoreBackupFn =
      "restoreBackup" in candidate && typeof candidate.restoreBackup === "function"
        ? candidate.restoreBackup
        : undefined;
    const fetchFn =
      "fetch" in candidate && typeof candidate.fetch === "function" ? candidate.fetch : undefined;
    return {
      get running(): boolean {
        return Boolean(candidate.running);
      },
      start(): void | Promise<void> {
        const result: unknown = Reflect.apply(startFn, candidate, []);
        return result instanceof Promise ? result.then(() => undefined) : undefined;
      },
      destroy(error?: unknown): Promise<void> {
        return Promise.resolve(Reflect.apply(destroyFn, candidate, [error])).then(() => undefined);
      },
      ...(exportBackupFn !== undefined && {
        async exportBackup(): Promise<Uint8Array> {
          const raw: unknown = await Promise.resolve(Reflect.apply(exportBackupFn, candidate, []));
          if (raw instanceof Uint8Array) return raw;
          if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
          throw new Error("Container exportBackup returned invalid payload.");
        },
      }),
      ...(restoreBackupFn !== undefined && {
        async restoreBackup(payload: Uint8Array): Promise<void> {
          await Promise.resolve(Reflect.apply(restoreBackupFn, candidate, [payload]));
        },
      }),
      ...(fetchFn !== undefined && {
        async fetch(request: Request): Promise<Response> {
          const res: unknown = await Promise.resolve(Reflect.apply(fetchFn, candidate, [request]));
          if (!(res instanceof Response)) {
            throw new Error("Container fetch returned invalid Response.");
          }
          return res;
        },
      }),
    };
  }
  return undefined;
}

function adaptStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  return {
    sql: {
      exec(query, ...bindings) {
        return storage.sql.exec(query, ...bindings);
      },
    },
    transactionSync<T>(closure: () => T): T {
      return storage.transactionSync(closure);
    },
  };
}

/**
 * Narrow production/test container machine adapter:
 * - When Cloudflare Containers (`ctx.container`) is attached to the DO, delegates start/stop/running to it.
 * - When running in Miniflare or environments without a container daemon, simulates an isolated container
 *   whose running state persists in DO KV so eviction keepalive resets and R2 DirectoryBackup restore flows
 *   can be tested end-to-end across restarts.
 */
function createContainerMachine(ctx: DurableObjectState): ContainerMachinePort {
  const cfContainer = readCloudflareContainer(ctx);

  return {
    async start(input: ContainerStartInput): Promise<ContainerStartResult> {
      const instanceId = `ctr-${crypto.randomUUID()}`;
      if (cfContainer) {
        await cfContainer.start();
      }
      const prevStarts = (await ctx.storage.get<number>(SIMULATED_START_COUNT_KEY)) ?? 0;
      await ctx.storage.put(SIMULATED_START_COUNT_KEY, prevStarts + 1);
      await ctx.storage.put(SIMULATED_INSTANCE_KEY, instanceId);
      if (input.backupKey && input.backupPayload) {
        await ctx.storage.put(SIMULATED_RESTORED_KEY, input.backupKey);
        await restorePayload(instanceId, input.backupPayload);
      }
      return { instanceId };
    },

    async stop(instanceId: string): Promise<void> {
      if (cfContainer) {
        await cfContainer.destroy();
      }
      const active = await ctx.storage.get<string>(SIMULATED_INSTANCE_KEY);
      if (active === instanceId) {
        await ctx.storage.delete(SIMULATED_INSTANCE_KEY);
      }
    },

    async isRunning(instanceId: string): Promise<boolean> {
      if (cfContainer) {
        return cfContainer.running;
      }
      const active = await ctx.storage.get<string>(SIMULATED_INSTANCE_KEY);
      return active === instanceId;
    },

    async createDirectoryBackup(instanceId: string): Promise<ContainerBackupResult> {
      if (cfContainer?.exportBackup) {
        return { payload: await cfContainer.exportBackup() };
      }
      if (cfContainer?.fetch) {
        const res = await cfContainer.fetch(
          new Request("http://container/_sigo/backup", { method: "GET" }),
        );
        if (!res.ok) {
          throw new Error(`Container backup export failed with HTTP ${res.status}.`);
        }
        return { payload: new Uint8Array(await res.arrayBuffer()) };
      }
      const existingPayload = await ctx.storage.get<ArrayBuffer | Uint8Array>(
        SIMULATED_BACKUP_PAYLOAD_KEY,
      );
      if (existingPayload) {
        return {
          payload:
            existingPayload instanceof Uint8Array
              ? existingPayload
              : new Uint8Array(existingPayload),
        };
      }
      const restoredFrom = (await ctx.storage.get<string>(SIMULATED_RESTORED_KEY)) ?? null;
      const metadata = JSON.stringify({
        format: "sigo-directory-backup-v1",
        instanceId,
        restoredFrom,
        createdAt: Date.now(),
      });
      return { payload: new TextEncoder().encode(metadata) };
    },

    async restoreDirectoryBackup(instanceId: string, payload: Uint8Array): Promise<void> {
      await restorePayload(instanceId, payload);
    },
  };

  async function restorePayload(_instanceId: string, payload: Uint8Array): Promise<void> {
    if (cfContainer?.restoreBackup) {
      await cfContainer.restoreBackup(payload);
      return;
    }
    if (cfContainer?.fetch) {
      const body = new Uint8Array(payload.byteLength);
      body.set(payload);
      const res = await cfContainer.fetch(
        new Request("http://container/_sigo/backup", {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body,
        }),
      );
      if (!res.ok) {
        throw new Error(`Container backup restore failed with HTTP ${res.status}.`);
      }
      return;
    }
    await ctx.storage.put(SIMULATED_BACKUP_PAYLOAD_KEY, payload);
  }
}

function createR2BackupPort(bucket: R2Bucket): DirectoryBackupPort {
  return {
    async put(key: string, payload: Uint8Array): Promise<void> {
      await bucket.put(key, payload, {
        httpMetadata: { contentType: "application/octet-stream" },
      });
    },
    async get(key: string): Promise<Uint8Array | null> {
      const object = await bucket.get(key);
      if (!object) return null;
      return new Uint8Array(await object.arrayBuffer());
    },
  };
}

function createRuntimeMeterPort(d1: D1Database): RuntimeMeterPort {
  return {
    async checkQuota(accountId: string, nowMs: number) {
      const usage = await getCloudUsage(openDatabase(d1), accountId, nowMs);
      return {
        exhausted: usage.exhausted,
        warning80: usage.warning80,
        remainingSeconds: usage.remainingSeconds,
      };
    },
    async recordUsage(input) {
      const result = await recordRuntimeUsage(openDatabase(d1), input);
      return {
        applied: result.applied,
        exhausted: result.usage.exhausted,
        warning80: result.usage.warning80,
        remainingSeconds: result.usage.remainingSeconds,
      };
    },
  };
}

function createAlarmSchedulerPort(storage: DurableObjectStorage): AlarmSchedulerPort {
  return {
    async setAlarm(scheduledTimeMs: number): Promise<void> {
      await storage.setAlarm(scheduledTimeMs);
    },
    async deleteAlarm(): Promise<void> {
      await storage.deleteAlarm();
    },
    async getAlarm(): Promise<number | null> {
      return (await storage.getAlarm()) ?? null;
    },
  };
}

/**
 * Per-Cloud-environment Durable Object (ADR-0030): manages one isolated container across
 * `Running`, `Hibernated`, and `Waking`, coalescing concurrent boots, persisting state to R2
 * via `DirectoryBackup`, metering active runtime seconds against `CloudRuntimeLedger`, and
 * waking on scheduled `onWake` alarms without ever holding plaintext conversation data.
 */
export class CloudEnvironmentDO extends DurableObject<CloudEnvironmentBindings> {
  private controller: CloudEnvironmentController | null = null;

  private async ensureController(identity?: {
    environmentId: string;
    accountId: string;
  }): Promise<CloudEnvironmentController | null> {
    if (this.controller) return this.controller;

    let environmentId = identity?.environmentId;
    let accountId = identity?.accountId;
    if (environmentId && accountId) {
      await this.ctx.storage.put(IDENTITY_ENVIRONMENT_KEY, environmentId);
      await this.ctx.storage.put(IDENTITY_ACCOUNT_KEY, accountId);
    } else {
      environmentId = await this.ctx.storage.get<string>(IDENTITY_ENVIRONMENT_KEY);
      accountId = await this.ctx.storage.get<string>(IDENTITY_ACCOUNT_KEY);
    }
    if (!environmentId || !accountId) return null;

    const store = openDurableObjectSqliteStore(adaptStorage(this.ctx.storage));
    this.controller = new CloudEnvironmentController({
      environmentId,
      accountId,
      store,
      container: createContainerMachine(this.ctx),
      backups: createR2BackupPort(this.env.CLOUD_STORAGE),
      ledger: createRuntimeMeterPort(this.env.DB),
      alarms: createAlarmSchedulerPort(this.ctx.storage),
      onStateChange: async (status) => {
        await updateCloudEnvironmentMirror(openDatabase(this.env.DB), {
          environmentId: status.environmentId,
          state: status.state,
          activeBackupKey: status.activeBackupKey,
        });
      },
    });
    return this.controller;
  }

  async configure(environmentId: string, accountId: string): Promise<CloudEnvironmentStatus> {
    const controller = await this.ensureController({ environmentId, accountId });
    if (!controller) throw new Error("Failed to initialize CloudEnvironmentDO controller.");
    return controller.status();
  }

  async status(): Promise<CloudEnvironmentStatus | null> {
    const controller = await this.ensureController();
    return controller ? controller.status() : null;
  }

  async wake(reason?: string): Promise<CloudWakeResult> {
    const controller = await this.ensureController();
    if (!controller) throw new Error("CloudEnvironmentDO has not been configured.");
    return controller.wake(reason ? { reason } : {});
  }

  async hibernate(input?: {
    nextWakeAt?: number | null;
    runtimeSecondsDelta?: number;
    settlementId?: string;
    reason?: string;
  }): Promise<CloudEnvironmentStatus> {
    const controller = await this.ensureController();
    if (!controller) throw new Error("CloudEnvironmentDO has not been configured.");
    return controller.hibernate(input ?? {});
  }

  async heartbeat(input?: {
    runtimeSecondsDelta?: number;
    settlementId?: string;
    nextWakeAt?: number | null;
  }): Promise<CloudHeartbeatResult> {
    const controller = await this.ensureController();
    if (!controller) throw new Error("CloudEnvironmentDO has not been configured.");
    return controller.heartbeat(input ?? {});
  }

  async alarm(): Promise<void> {
    const controller = await this.ensureController();
    if (!controller) return;
    await controller.onAlarm();
  }
}
