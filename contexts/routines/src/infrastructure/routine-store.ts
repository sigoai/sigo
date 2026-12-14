import type { SqliteStore } from "@sigo/sqlite-store";

import { createOutputMethods, type OutputMethods } from "./routine-store-outputs.ts";
import { createRoutineRowMethods, type RoutineRowMethods } from "./routine-store-routines.ts";
import { createWebhookMethods, type WebhookMethods } from "./routine-store-webhooks.ts";
import type { RoutineVault } from "./vault.ts";

export type {
  InboundDeliveryRecord,
  InsertRoutineRow,
  InsertWebhookEndpointInput,
  RoutineProposalRecord,
  WebhookEndpointRecord,
} from "./routine-store-records.ts";

/** Authoritative SQLite repository for `@sigo/routines` over `bots.sqlite`. */
export interface RoutineStore extends RoutineRowMethods, WebhookMethods, OutputMethods {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;
}

/** Construct the authoritative SQLite repository for `@sigo/routines` over `bots.sqlite`. */
export function createRoutineStore(options: {
  readonly sqlite: SqliteStore;
  readonly vault: RoutineVault;
  readonly environmentId: string;
}): RoutineStore {
  const routineRows = createRoutineRowMethods(options.sqlite);
  return {
    sqlite: options.sqlite,
    environmentId: options.environmentId,
    ...routineRows,
    ...createWebhookMethods(options, (routineId, executor) =>
      routineRows.getRoutine(routineId, executor),
    ),
    ...createOutputMethods(options.sqlite),
  };
}
