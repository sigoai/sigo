import type { RoutineStore } from "../infrastructure/routine-store.ts";
import type { CrudOperationsApi } from "./routine-service-crud.ts";
import type { ExecOperationsApi } from "./routine-service-exec.ts";
import type { MigrationOperationsApi } from "./routine-service-migration.ts";
import type { ProposalOperationsApi } from "./routine-service-proposals.ts";
import type { RoutineMutationOperationsApi } from "./routine-service-routine-mutations.ts";
import type { RoutineExecutionPort, RoutineServiceOptions } from "./routine-service-types.ts";
import type { WebhookOperationsApi } from "./routine-service-webhook.ts";

export interface RoutineServiceRuntime {
  readonly options: RoutineServiceOptions;
  readonly store: RoutineStore;
  readonly execution: RoutineExecutionPort;
  readonly clock: () => number;
  readonly defaultHooksOrigin: () => string;
  readonly pendingProposalUrls: Map<
    string,
    { readonly oneTimeWebhookUrl: string; readonly routineId: string }
  >;
  crud: CrudOperationsApi & RoutineMutationOperationsApi;
  exec: ExecOperationsApi;
  webhook: WebhookOperationsApi;
  proposals: ProposalOperationsApi;
  migration: MigrationOperationsApi;
}
