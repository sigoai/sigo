import {
  type DeleteRoutineRequest,
  type DeleteRoutineResponse,
  type RoutineSummary,
  type ToggleRoutineRequest,
} from "../contract.ts";
import { initialNextRunAt } from "./routine-service-helpers.ts";
import { type RoutineServiceRuntime } from "./routine-service-runtime.ts";
import { RoutineServiceError } from "./routine-service-types.ts";

export interface RoutineMutationOperationsApi {
  toggleRoutine(input: ToggleRoutineRequest): RoutineSummary;
  deleteRoutine(input: DeleteRoutineRequest): Promise<DeleteRoutineResponse>;
  deleteRoutinesForBot(botId: string): Promise<void>;
}

export function createRoutineMutationOperations(
  runtime: RoutineServiceRuntime,
): RoutineMutationOperationsApi {
  const { options, store, clock } = runtime;

  function toggleRoutine(input: ToggleRoutineRequest): RoutineSummary {
    const now = clock();
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    const nextRunAt = initialNextRunAt(existing.id, existing.trigger, input.enabled, now);
    const res = store.updateRoutine(existing.id, {
      ...(input.expectedVersion !== undefined && { expectedVersion: input.expectedVersion }),
      enabled: input.enabled,
      nextRunAt,
      now,
    });
    if (!res.ok) {
      throw new RoutineServiceError(
        res.reason === "not_found" ? "routine_not_found" : "version_conflict",
        res.reason === "not_found"
          ? `Routine "${existing.id}" not found.`
          : `Routine "${existing.id}" changed concurrently.`,
      );
    }
    runtime.crud.invalidatePendingProposalsForRoutine(res.routine.id, now);
    return res.routine;
  }

  async function deleteRoutine(input: DeleteRoutineRequest): Promise<DeleteRoutineResponse> {
    const now = clock();
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    const endpoint =
      existing.trigger.kind === "webhook"
        ? store.getWebhookEndpointByRoutineId(existing.id)
        : undefined;

    runtime.crud.invalidatePendingProposalsForRoutine(existing.id, now);

    const res = store.deleteRoutine(existing.id, input.expectedVersion);
    if (!res.ok) {
      throw new RoutineServiceError(
        res.reason === "not_found" ? "routine_not_found" : "version_conflict",
        res.reason === "not_found"
          ? `Routine "${existing.id}" not found.`
          : `Routine "${existing.id}" changed concurrently.`,
      );
    }

    if (endpoint && options.relayRegistry) {
      await options.relayRegistry.deleteRoute(endpoint.routeId).catch(() => undefined);
    }

    return { deleted: true, routineId: existing.id };
  }

  async function deleteRoutinesForBot(botId: string): Promise<void> {
    const routes = store.deleteRoutinesForBot(botId);
    if (options.relayRegistry) {
      for (const routeId of routes) {
        await options.relayRegistry.deleteRoute(routeId).catch(() => undefined);
      }
    }
  }

  return { toggleRoutine, deleteRoutine, deleteRoutinesForBot };
}
