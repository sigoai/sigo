import type { SqliteStore } from "@sigo/sqlite-store";

import {
  createCredentialMethods,
  type CredentialMethods,
} from "./model-access-store-credentials.ts";
import { createBotModelMethods, type BotModelMethods } from "./model-access-store-models.ts";
import { createQuotaMethods, type QuotaMethods } from "./model-access-store-quota.ts";
import { createCliRuntimeMethods, type CliRuntimeMethods } from "./model-access-store-runtime.ts";

export type {
  BotModelRow,
  CredentialRow,
  EnqueueQuotaEventStoreInput,
  QuotaWindowRow,
  UpsertBotModelStoreInput,
  UpsertCredentialStoreInput,
  UpsertQuotaWindowStoreInput,
} from "./model-access-store-helpers.ts";

/** Authoritative SQLite repository for `@sigo/model-access` tables in `bots.sqlite`. */
export interface ModelAccessStore
  extends CredentialMethods, BotModelMethods, QuotaMethods, CliRuntimeMethods {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;
}

export function createModelAccessStore(
  sqlite: SqliteStore,
  environmentId: string,
  masterKey: Uint8Array,
): ModelAccessStore {
  return {
    sqlite,
    environmentId,
    ...createCredentialMethods(sqlite, environmentId, masterKey),
    ...createBotModelMethods(sqlite),
    ...createQuotaMethods(sqlite, environmentId),
    ...createCliRuntimeMethods(sqlite),
  };
}
