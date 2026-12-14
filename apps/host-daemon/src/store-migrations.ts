import { existsSync } from "node:fs";
import { join } from "node:path";

import { Access, ServiceDiscovery } from "@sigo/access/server";
import {
  loadAccountLink,
  loadEnvironmentId,
  resetEnvironmentStateCache,
} from "@sigo/environment/server";
import { InboxMarks, Notifications, PUSH_REGISTRATION_CASCADE } from "@sigo/notifications/server";
import {
  assertPrivateStateDirectory,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type MigrationProgressEvent,
} from "@sigo/sqlite-store";

import { BOT_RUNTIME_MIGRATIONS } from "./bot-runtime-storage.ts";
import { replicaSchema } from "./workspace-replica-schema.ts";
import { replicaDatabaseFile } from "./workspace-replica-scope.ts";

export interface MigrateStateDirectoryStoresOptions {
  readonly stateDirectory: string;
  readonly openStore?: typeof openNodeSqliteStore;
  readonly now?: () => number;
  readonly progressThresholdMs?: number;
  readonly onProgress?: (progress: MigrationProgressEvent) => void;
}

export interface MigrateStateDirectoryStoresResult {
  readonly durationMs: number;
  readonly migratedStores: readonly string[];
  readonly appliedCount: number;
}

/**
 * Open and run candidate SQLite store migrations for every persisted store currently present in
 * `stateDirectory` (ADR-0067, ADR-0068). Used during copy-based pre-upgrade migration rehearsal
 * without starting network listeners, timers, or background workers.
 */
export function migrateStateDirectoryStores(
  options: MigrateStateDirectoryStoresOptions,
): MigrateStateDirectoryStoresResult {
  const { stateDirectory } = options;
  assertPrivateStateDirectory(stateDirectory);
  const openStore = options.openStore ?? openNodeSqliteStore;
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const migratedStores: string[] = [];
  let appliedCount = 0;

  if (existsSync(join(stateDirectory, "environment.sqlite"))) {
    loadEnvironmentId(stateDirectory);
    loadAccountLink(stateDirectory);
    resetEnvironmentStateCache(stateDirectory);
    migratedStores.push("environment.sqlite");
  }

  const hasNotifications = existsSync(join(stateDirectory, "notifications.sqlite"));
  if (hasNotifications) {
    const notifications = new Notifications(stateDirectory);
    notifications.close();
    const marks = new InboxMarks(stateDirectory, "rehearsal");
    marks.close();
    migratedStores.push("notifications.sqlite");
  }

  if (existsSync(join(stateDirectory, "access.sqlite"))) {
    const access = new Access(
      stateDirectory,
      {
        environmentId: "rehearsal",
        serviceDiscovery: new ServiceDiscovery(),
        environmentKey: "",
        linkedAccount: () => undefined,
        readLinkStatus: async () => ({ linked: false }),
      },
      hasNotifications ? [PUSH_REGISTRATION_CASCADE] : [],
    );
    access.close();
    migratedStores.push("access.sqlite");
  }

  const botsPath = join(stateDirectory, "bots.sqlite");
  if (existsSync(botsPath)) {
    const store = openStore(botsPath, { privateDir: true });
    try {
      const report = runNamespaceMigrations(store, BOT_RUNTIME_MIGRATIONS, {
        now,
        ...(options.progressThresholdMs !== undefined && {
          progressThresholdMs: options.progressThresholdMs,
        }),
        ...(options.onProgress && { onProgress: options.onProgress }),
      });
      appliedCount += report.applied.length;
      migratedStores.push("bots.sqlite");
    } finally {
      store.close();
    }
  }

  const replicaPath = join(stateDirectory, replicaDatabaseFile);
  if (existsSync(replicaPath)) {
    const store = openStore(replicaPath, { privateDir: true });
    try {
      store.exec("PRAGMA secure_delete = ON");
      const report = runNamespaceMigrations(store, [replicaSchema], {
        now,
        ...(options.progressThresholdMs !== undefined && {
          progressThresholdMs: options.progressThresholdMs,
        }),
        ...(options.onProgress && { onProgress: options.onProgress }),
      });
      appliedCount += report.applied.length;
      migratedStores.push(replicaDatabaseFile);
    } finally {
      store.close();
    }
  }

  return {
    durationMs: Math.max(0, now() - startedAt),
    migratedStores,
    appliedCount,
  };
}
