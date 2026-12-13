import { defineBotTool, defineBotToolPack, type BotToolPack } from "@sigo/bot-tooling";
import { z } from "zod";

import {
  formatCooldownLabel,
  formatTriggerSummary,
  routineModelSlotSchema,
  routineTriggerInputSchema,
} from "../contract.ts";
import { RoutineServiceError, type RoutineService } from "./routine-service.ts";

/** Canonical BotToolPack name registered with `BotToolPackRegistry` in `apps/host-daemon`. */
export const ROUTINES_TOOL_PACK_NAME = "routines" as const;

/**
 * Construct the `@sigo/routines` `BotToolPack` (`list_routines`, `propose_routine_create`,
 * `propose_routine_update`, `propose_routine_delete`).
 *
 * Security & UX invariant (SIGO-377):
 * - Bots NEVER mutate persistent routines directly; every create/update/delete proposal opens
 *   an inline `SettingsCard` (`settingKind: "automation"`) requiring explicit user confirmation.
 * - `list_routines` NEVER returns raw webhook tokens or HMAC secrets.
 */
export function createRoutinesToolPack(service: RoutineService): BotToolPack {
  const listRoutinesTool = defineBotTool({
    name: "list_routines",
    description:
      "List this Bot's standing Routines (Schedule, Condition, and Webhook triggers), their version numbers, enabled states, and masked trigger summaries.",
    effect: "read",
    inputSchema: z.object({}),
    async execute(_args, ctx) {
      const routines = service.listRoutines(ctx.botId);
      if (routines.length === 0) {
        return {
          text: "No standing routines are configured for this Bot yet.",
          details: { count: 0, routines: [] },
        };
      }
      const lines = routines.map((routine) => {
        const status = routine.enabled ? "enabled" : "disabled";
        const cond =
          routine.conditionState !== undefined ? ` · state=${routine.conditionState.state}` : "";
        return `- ${routine.name} (id=${routine.id}, v${routine.version}, ${status}, ${routine.trigger.kind}: ${formatTriggerSummary(routine.trigger)}${cond}, slot=${routine.modelSlot}, ${formatCooldownLabel(routine.cooldownMs)})`;
      });
      return {
        text: `Standing routines (${routines.length}):\n${lines.join("\n")}`,
        details: {
          count: routines.length,
          routines: routines.map((r) => ({
            id: r.id,
            name: r.name,
            version: r.version,
            enabled: r.enabled,
            triggerKind: r.trigger.kind,
            triggerSummary: formatTriggerSummary(r.trigger),
            modelSlot: r.modelSlot,
            cooldownMs: r.cooldownMs,
          })),
        },
      };
    },
  });

  const proposeRoutineCreateTool = defineBotTool({
    name: "propose_routine_create",
    description:
      "Propose creating a new standing Routine (Schedule, deterministic Condition, or sealed Webhook). Opens a SettingsCard in the conversation for explicit user confirmation.",
    effect: "own_write",
    inputSchema: z.object({
      name: z.string().trim().min(1).max(120),
      instructions: z.string().trim().min(1).max(4000),
      trigger: routineTriggerInputSchema,
      modelSlot: routineModelSlotSchema.optional(),
      enabled: z.boolean().optional(),
      cooldownMs: z
        .number()
        .int()
        .nonnegative()
        .max(7 * 24 * 60 * 60 * 1000)
        .optional(),
    }),
    async execute(args, ctx) {
      try {
        const result = service.proposeCreate({
          botId: ctx.botId,
          name: args.name,
          instructions: args.instructions,
          trigger: args.trigger,
          ...(args.modelSlot !== undefined && { modelSlot: args.modelSlot }),
          ...(args.enabled !== undefined && { enabled: args.enabled }),
          ...(args.cooldownMs !== undefined && { cooldownMs: args.cooldownMs }),
        });
        return {
          text: `Opened a Settings card to confirm creating routine "${args.name}" (${formatTriggerSummary(args.trigger)}). Waiting for user confirmation.`,
          details: { proposalId: result.proposalId, cardId: result.cardId },
        };
      } catch (error: unknown) {
        const message =
          error instanceof RoutineServiceError ? error.message : "Could not propose routine.";
        return { text: message, isError: true };
      }
    },
  });

  const proposeRoutineUpdateTool = defineBotTool({
    name: "propose_routine_update",
    description:
      "Propose editing an existing Routine. Opens a SettingsCard for explicit user confirmation and rejects stale edits if the routine changed concurrently.",
    effect: "own_write",
    inputSchema: z.object({
      routineId: z.string().min(1).max(64),
      expectedVersion: z.number().int().positive().optional(),
      name: z.string().trim().min(1).max(120).optional(),
      instructions: z.string().trim().min(1).max(4000).optional(),
      trigger: routineTriggerInputSchema.optional(),
      modelSlot: routineModelSlotSchema.optional(),
      enabled: z.boolean().optional(),
      cooldownMs: z
        .number()
        .int()
        .nonnegative()
        .max(7 * 24 * 60 * 60 * 1000)
        .optional(),
    }),
    async execute(args, ctx) {
      const existing = service.getRoutine(args.routineId);
      if (!existing || existing.botId !== ctx.botId) {
        return { text: `Routine "${args.routineId}" was not found for this Bot.`, isError: true };
      }
      try {
        const result = service.proposeUpdate({
          routineId: args.routineId,
          ...(args.expectedVersion !== undefined && { expectedVersion: args.expectedVersion }),
          ...(args.name !== undefined && { name: args.name }),
          ...(args.instructions !== undefined && { instructions: args.instructions }),
          ...(args.trigger !== undefined && { trigger: args.trigger }),
          ...(args.modelSlot !== undefined && { modelSlot: args.modelSlot }),
          ...(args.enabled !== undefined && { enabled: args.enabled }),
          ...(args.cooldownMs !== undefined && { cooldownMs: args.cooldownMs }),
        });
        return {
          text: `Opened a Settings card to confirm updating routine "${existing.name}" (v${existing.version}). Waiting for user confirmation.`,
          details: { proposalId: result.proposalId, cardId: result.cardId },
        };
      } catch (error: unknown) {
        const message =
          error instanceof RoutineServiceError ? error.message : "Could not propose update.";
        return { text: message, isError: true };
      }
    },
  });

  const proposeRoutineDeleteTool = defineBotTool({
    name: "propose_routine_delete",
    description:
      "Propose deleting an existing Routine. Opens a SettingsCard for explicit user confirmation and rejects stale deletes if the routine changed concurrently.",
    effect: "own_write",
    inputSchema: z.object({
      routineId: z.string().min(1).max(64),
      expectedVersion: z.number().int().positive().optional(),
    }),
    async execute(args, ctx) {
      const existing = service.getRoutine(args.routineId);
      if (!existing || existing.botId !== ctx.botId) {
        return { text: `Routine "${args.routineId}" was not found for this Bot.`, isError: true };
      }
      try {
        const result = service.proposeDelete({
          routineId: args.routineId,
          ...(args.expectedVersion !== undefined && { expectedVersion: args.expectedVersion }),
        });
        return {
          text: `Opened a Settings card to confirm deleting routine "${existing.name}" (v${existing.version}). Waiting for user confirmation.`,
          details: { proposalId: result.proposalId, cardId: result.cardId },
        };
      } catch (error: unknown) {
        const message =
          error instanceof RoutineServiceError ? error.message : "Could not propose deletion.";
        return { text: message, isError: true };
      }
    },
  });

  return defineBotToolPack({
    name: ROUTINES_TOOL_PACK_NAME,
    description:
      "List standing Routines and propose creating, editing, or deleting Schedule, Condition, and Webhook automations via user-confirmed Settings cards.",
    tools: [
      listRoutinesTool,
      proposeRoutineCreateTool,
      proposeRoutineUpdateTool,
      proposeRoutineDeleteTool,
    ],
  });
}
