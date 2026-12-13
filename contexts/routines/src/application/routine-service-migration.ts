import { type SqliteExecutor } from "@sigo/sqlite-store";

import {
  type BotRoutinesMigrationBundle,
  type RepointWebhookTarget,
  type RoutineMigrationEntry,
} from "../contract.ts";
import { createUninitializedConditionState } from "../domain/condition.ts";
import { type WebhookEndpointRecord } from "../infrastructure/routine-store.ts";
import { initialNextRunAt, prepareBotRoutinesImport } from "./routine-service-helpers.ts";
import { type RoutineServiceRuntime } from "./routine-service-runtime.ts";
import type {
  ImportBotRoutinesResult,
  PreparedBotRoutinesImport,
} from "./routine-service-types.ts";

export interface MigrationOperationsApi {
  exportBotRoutines(botId: string): BotRoutinesMigrationBundle;
  applyPreparedBotRoutinesImport(
    prepared: PreparedBotRoutinesImport,
    importOptions?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): ImportBotRoutinesResult;
  importBotRoutines(
    bundle: BotRoutinesMigrationBundle,
    importOptions?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): Promise<ImportBotRoutinesResult>;
}

export function createMigrationOperations(runtime: RoutineServiceRuntime): MigrationOperationsApi {
  const { store, clock } = runtime;
  function exportBotRoutines(botId: string): BotRoutinesMigrationBundle {
    const routines = store.listRoutines(botId);
    const entries: RoutineMigrationEntry[] = [];
    for (const routine of routines) {
      let endpoint: WebhookEndpointRecord | undefined;
      if (routine.trigger.kind === "webhook") {
        endpoint = store.getWebhookEndpointByRoutineId(routine.id);
      }
      entries.push({
        id: routine.id,
        name: routine.name,
        instructions: routine.instructions,
        trigger: routine.trigger,
        modelSlot: routine.modelSlot,
        enabled: routine.enabled,
        cooldownMs: routine.cooldownMs,
        ...(endpoint !== undefined && {
          webhookRoute: {
            routeId: endpoint.routeId,
            tokenHash: endpoint.tokenHash,
            urlOrigin: endpoint.urlOrigin,
            ...(endpoint.hmacHeader !== undefined && { hmacHeader: endpoint.hmacHeader }),
            hmacAlgorithm: endpoint.hmacAlgorithm,
            ...(endpoint.hmacSecret !== undefined && { hmacSecret: endpoint.hmacSecret }),
          },
        }),
      });
    }

    return {
      version: 1,
      botId,
      notificationsMuted: store.isBotMuted(botId),
      routines: entries,
    };
  }

  function applyPreparedBotRoutinesImport(
    prepared: PreparedBotRoutinesImport,
    importOptions?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): ImportBotRoutinesResult {
    const { bundle, generatedKeysByRoutineId } = prepared;
    const now = clock();
    const botId = importOptions?.targetBotId ?? bundle.botId;
    const webhookRoutesToRepoint: RepointWebhookTarget[] = [];

    const applyImport = (tx: SqliteExecutor) => {
      store.setBotMuted(botId, bundle.notificationsMuted, now, tx);

      for (const entry of bundle.routines) {
        const existing = store.getRoutine(entry.id, tx);
        if (existing) {
          store.deleteRoutine(entry.id, undefined, tx);
        }

        const nextRunAt = initialNextRunAt(entry.id, entry.trigger, entry.enabled, now);
        store.insertRoutine(
          {
            id: entry.id,
            environmentId: store.environmentId,
            botId,
            name: entry.name,
            instructions: entry.instructions,
            trigger: entry.trigger,
            modelSlot: entry.modelSlot,
            enabled: entry.enabled,
            cooldownMs: entry.cooldownMs,
            nextRunAt,
            now,
          },
          tx,
        );

        if (entry.trigger.kind === "condition") {
          // Ensure migrated Condition routines start uninitialized so wake sets baseline without firing.
          store.saveConditionState(entry.id, createUninitializedConditionState(), now, tx);
        }

        if (entry.webhookRoute) {
          const keys = generatedKeysByRoutineId.get(entry.id);
          if (!keys) throw new Error(`Missing destination ingress key for routine "${entry.id}".`);
          store.upsertWebhookEndpoint(
            {
              routeId: entry.webhookRoute.routeId,
              routineId: entry.id,
              botId,
              environmentId: store.environmentId,
              tokenHash: entry.webhookRoute.tokenHash,
              urlOrigin: entry.webhookRoute.urlOrigin,
              ingressPublicKey: keys.ingressPublicKey,
              ingressPrivateKeyPkcs8Base64: keys.ingressPrivateKeyPkcs8Base64,
              ...(entry.webhookRoute.hmacSecret !== undefined && {
                hmacSecret: entry.webhookRoute.hmacSecret,
              }),
              ...(entry.webhookRoute.hmacHeader !== undefined && {
                hmacHeader: entry.webhookRoute.hmacHeader,
              }),
              hmacAlgorithm: entry.webhookRoute.hmacAlgorithm,
              relayRegistered: true,
              now,
            },
            tx,
          );
          webhookRoutesToRepoint.push({
            routeId: entry.webhookRoute.routeId,
            routineId: entry.id,
            botId,
            targetEnvironmentId: store.environmentId,
            targetIngressPublicKey: keys.ingressPublicKey,
          });
        }
      }
    };

    if (importOptions?.tx) {
      applyImport(importOptions.tx);
    } else {
      store.sqlite.transaction(applyImport);
    }

    return {
      importedCount: bundle.routines.length,
      webhookRoutesToRepoint,
    };
  }

  async function importBotRoutines(
    bundle: BotRoutinesMigrationBundle,
    importOptions?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): Promise<ImportBotRoutinesResult> {
    const prepared = await prepareBotRoutinesImport(bundle);
    return applyPreparedBotRoutinesImport(prepared, importOptions);
  }

  return {
    exportBotRoutines,
    applyPreparedBotRoutinesImport,
    importBotRoutines,
  };
}
