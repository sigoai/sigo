import { buildWebhookHooksOrigin } from "../contract.ts";
import { createCrudOperations, type CrudOperationsApi } from "./routine-service-crud.ts";
import { createExecOperations, type ExecOperationsApi } from "./routine-service-exec.ts";
import { prepareBotRoutinesImport } from "./routine-service-helpers.ts";
import {
  createMigrationOperations,
  type MigrationOperationsApi,
} from "./routine-service-migration.ts";
import {
  createProposalOperations,
  type ProposalOperationsApi,
} from "./routine-service-proposals.ts";
import {
  createRoutineMutationOperations,
  type RoutineMutationOperationsApi,
} from "./routine-service-routine-mutations.ts";
import type { RoutineServiceRuntime } from "./routine-service-runtime.ts";
import type { RoutineService, RoutineServiceOptions } from "./routine-service-types.ts";
import { createWebhookOperations, type WebhookOperationsApi } from "./routine-service-webhook.ts";

export { RoutineServiceError, type RoutineServiceErrorCode } from "./routine-service-types.ts";
export type {
  ApplyProposalResult,
  ImportBotRoutinesResult,
  PreparedBotRoutinesImport,
  RoutineContextSnapshot,
  RoutineExecutionPort,
  RoutineQuotaPort,
  RoutineService,
  RoutineServiceOptions,
  RoutineTurnExecutionResult,
  RepositoryConditionPort,
  ConnectorConditionPort,
  RelayWebhookRegistryPort,
} from "./routine-service-types.ts";
export { prepareBotRoutinesImport } from "./routine-service-helpers.ts";

/** Construct the authoritative `@sigo/routines` application service. */
export function createRoutineService(options: RoutineServiceOptions): RoutineService {
  const { store, execution } = options;
  const clock = options.now ?? (() => Date.now());
  const defaultHooksOrigin = options.defaultHooksOrigin ?? (() => buildWebhookHooksOrigin());

  let crudBase!: CrudOperationsApi;
  let mutations!: RoutineMutationOperationsApi;
  let exec!: ExecOperationsApi;
  let webhook!: WebhookOperationsApi;
  let proposals!: ProposalOperationsApi;
  let migration!: MigrationOperationsApi;

  const runtime: RoutineServiceRuntime = {
    options,
    store,
    execution,
    clock,
    defaultHooksOrigin,
    pendingProposalUrls: new Map(),
    get crud() {
      return { ...crudBase, ...mutations };
    },
    get exec() {
      return exec;
    },
    get webhook() {
      return webhook;
    },
    get proposals() {
      return proposals;
    },
    get migration() {
      return migration;
    },
  };

  crudBase = createCrudOperations(runtime);
  mutations = createRoutineMutationOperations(runtime);
  exec = createExecOperations(runtime);
  webhook = createWebhookOperations(runtime);
  proposals = createProposalOperations(runtime);
  migration = createMigrationOperations(runtime);

  return {
    store,
    environmentId: store.environmentId,
    listRoutines: (botId) => store.listRoutines(botId),
    getRoutine: (routineId) => store.getRoutine(routineId),
    listRecentOutputs: (routineId, limit) => store.listRecentOutputs(routineId, limit),
    ...crudBase,
    ...mutations,
    ...exec,
    ...webhook,
    getNextScheduledWakeAt: () => store.getNextScheduledWakeAt(),
    resetConditionBaselinesOnWake: () => store.resetAllConditionBaselines(clock()),
    ...proposals,
    ...migration,
    prepareBotRoutinesImport,
  };
}
