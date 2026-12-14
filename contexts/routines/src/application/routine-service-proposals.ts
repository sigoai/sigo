import { randomBytes } from "node:crypto";

import { z } from "zod";

import {
  DEFAULT_ROUTINE_COOLDOWN_MS,
  buildAutomationSettingPayload,
  createRoutineRequestSchema,
  formatTriggerSummary,
  updateRoutineRequestSchema,
  type CreateRoutineRequest,
  type RoutineTrigger,
  type RoutineTriggerInput,
  type UpdateRoutineRequest,
} from "../contract.ts";
import { validateScheduleTrigger } from "../domain/schedule.ts";
import { type RoutineServiceRuntime } from "./routine-service-runtime.ts";
import { type ApplyProposalResult } from "./routine-service-types.ts";
import { RoutineServiceError } from "./routine-service-types.ts";

export interface ProposalOperationsApi {
  proposeCreate(input: CreateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  };
  proposeUpdate(input: UpdateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  };
  proposeDelete(input: {
    readonly routineId: string;
    readonly expectedVersion?: number | undefined;
  }): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  };
  applyProposalByCardId(cardId: string): Promise<ApplyProposalResult>;
  rejectProposalByCardId(cardId: string): boolean;
  claimProposalWebhookUrl(cardId: string): {
    readonly oneTimeWebhookUrl: string | null;
    readonly routineId: string | null;
  };
}

export type ProposalPayload =
  | { readonly action: "create"; readonly input: CreateRoutineRequest }
  | { readonly action: "update"; readonly input: UpdateRoutineRequest }
  | {
      readonly action: "toggle";
      readonly routineId: string;
      readonly enabled: boolean;
      readonly expectedVersion: number;
    }
  | { readonly action: "delete"; readonly routineId: string; readonly expectedVersion: number };

export const proposalPayloadSchema: z.ZodType<ProposalPayload> = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), input: createRoutineRequestSchema }),
  z.object({ action: z.literal("update"), input: updateRoutineRequestSchema }),
  z.object({
    action: z.literal("toggle"),
    routineId: z.string(),
    enabled: z.boolean(),
    expectedVersion: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("delete"),
    routineId: z.string(),
    expectedVersion: z.number().int().positive(),
  }),
]);

export function createProposalOperations(runtime: RoutineServiceRuntime): ProposalOperationsApi {
  const { options, store, clock, pendingProposalUrls } = runtime;

  function proposeCreate(input: CreateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  } {
    if (input.trigger.kind === "schedule") {
      const err = validateScheduleTrigger(input.trigger);
      if (err) throw new RoutineServiceError("invalid_schedule", err);
    }
    const now = clock();
    const proposalId = `rprop_${randomBytes(6).toString("hex")}`;
    const payload = buildAutomationSettingPayload({
      proposalId,
      action: "create",
      name: input.name,
      triggerKind: input.trigger.kind,
      triggerSummary: formatTriggerSummary(input.trigger),
      instructions: input.instructions,
      modelSlot: input.modelSlot ?? "routineCheap",
      cooldownMs: input.cooldownMs ?? DEFAULT_ROUTINE_COOLDOWN_MS,
      enabled: input.enabled ?? true,
    });

    store.insertProposal({
      id: proposalId,
      botId: input.botId,
      cardId: null,
      action: "create",
      targetRoutineId: null,
      expectedVersion: null,
      proposalJson: JSON.stringify({ action: "create", input }),
      now,
    });

    const opened = options.onOpenAutomationSettingCard?.({
      botId: input.botId,
      proposalId,
      payload,
    });
    if (opened?.cardId) {
      store.attachProposalCardId(proposalId, opened.cardId);
    }
    return { proposalId, ...(opened?.cardId !== undefined && { cardId: opened.cardId }) };
  }

  function proposeUpdate(input: UpdateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  } {
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    if (input.trigger?.kind === "schedule") {
      const err = validateScheduleTrigger(input.trigger);
      if (err) throw new RoutineServiceError("invalid_schedule", err);
    }
    const expectedVersion = input.expectedVersion ?? existing.version;
    const now = clock();
    const proposalId = `rprop_${randomBytes(6).toString("hex")}`;
    const previewTrigger: RoutineTrigger | RoutineTriggerInput = input.trigger ?? existing.trigger;

    const payload = buildAutomationSettingPayload({
      proposalId,
      action: "update",
      routineId: existing.id,
      expectedVersion,
      name: input.name ?? existing.name,
      triggerKind: previewTrigger.kind,
      triggerSummary: formatTriggerSummary(previewTrigger),
      instructions: input.instructions ?? existing.instructions,
      modelSlot: input.modelSlot ?? existing.modelSlot,
      cooldownMs: input.cooldownMs ?? existing.cooldownMs,
      enabled: input.enabled ?? existing.enabled,
    });

    store.insertProposal({
      id: proposalId,
      botId: existing.botId,
      cardId: null,
      action: "update",
      targetRoutineId: existing.id,
      expectedVersion,
      proposalJson: JSON.stringify({
        action: "update",
        input: { ...input, expectedVersion },
      }),
      now,
    });

    const opened = options.onOpenAutomationSettingCard?.({
      botId: existing.botId,
      proposalId,
      payload,
    });
    if (opened?.cardId) {
      store.attachProposalCardId(proposalId, opened.cardId);
    }
    return { proposalId, ...(opened?.cardId !== undefined && { cardId: opened.cardId }) };
  }

  function proposeDelete(input: {
    readonly routineId: string;
    readonly expectedVersion?: number | undefined;
  }): { readonly proposalId: string; readonly cardId?: string | undefined } {
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    const expectedVersion = input.expectedVersion ?? existing.version;
    const now = clock();
    const proposalId = `rprop_${randomBytes(6).toString("hex")}`;

    const payload = buildAutomationSettingPayload({
      proposalId,
      action: "delete",
      routineId: existing.id,
      expectedVersion,
      name: existing.name,
      triggerKind: existing.trigger.kind,
      triggerSummary: formatTriggerSummary(existing.trigger),
      instructions: existing.instructions,
      modelSlot: existing.modelSlot,
      cooldownMs: existing.cooldownMs,
      enabled: existing.enabled,
    });

    store.insertProposal({
      id: proposalId,
      botId: existing.botId,
      cardId: null,
      action: "delete",
      targetRoutineId: existing.id,
      expectedVersion,
      proposalJson: JSON.stringify({
        action: "delete",
        routineId: existing.id,
        expectedVersion,
      }),
      now,
    });

    const opened = options.onOpenAutomationSettingCard?.({
      botId: existing.botId,
      proposalId,
      payload,
    });
    if (opened?.cardId) {
      store.attachProposalCardId(proposalId, opened.cardId);
    }
    return { proposalId, ...(opened?.cardId !== undefined && { cardId: opened.cardId }) };
  }

  async function applyProposalByCardId(cardId: string): Promise<ApplyProposalResult> {
    const now = clock();
    const proposal = store.getProposalByCardId(cardId);
    if (!proposal) {
      return { ok: false, reason: "not_found", staleReason: "Automation proposal not found." };
    }
    if (proposal.status !== "pending") {
      return {
        ok: false,
        reason: "stale",
        staleReason: proposal.staleReason ?? "Stale request · already changed in Bot settings",
      };
    }

    const parsed = proposalPayloadSchema.safeParse(JSON.parse(proposal.proposalJson));
    if (!parsed.success) {
      store.settleProposal(proposal.id, "stale", now, "Invalid automation proposal.");
      return { ok: false, reason: "stale", staleReason: "Invalid automation proposal." };
    }

    const data = parsed.data;
    if (data.action === "create") {
      const created = await runtime.crud.createRoutine(data.input);
      store.settleProposal(proposal.id, "applied", now);
      if (created.oneTimeWebhookUrl) {
        pendingProposalUrls.set(cardId, {
          oneTimeWebhookUrl: created.oneTimeWebhookUrl,
          routineId: created.routine.id,
        });
      }
      return {
        ok: true,
        action: "create",
        routine: created.routine,
        routineId: created.routine.id,
        ...(created.oneTimeWebhookUrl !== undefined && {
          oneTimeWebhookUrl: created.oneTimeWebhookUrl,
        }),
      };
    }

    if (data.action === "update") {
      const current = store.getRoutine(data.input.routineId);
      if (
        !current ||
        (proposal.expectedVersion !== null && current.version !== proposal.expectedVersion)
      ) {
        const staleReason = "Stale request · already changed in Bot settings";
        store.settleProposal(proposal.id, "stale", now, staleReason);
        return { ok: false, reason: "stale", staleReason };
      }
      try {
        const updated = await runtime.crud.updateRoutine({
          ...data.input,
          ...(proposal.expectedVersion !== null && { expectedVersion: proposal.expectedVersion }),
        });
        store.settleProposal(proposal.id, "applied", now);
        return {
          ok: true,
          action: "update",
          routine: updated.routine,
          routineId: updated.routine.id,
          ...(updated.oneTimeWebhookUrl !== undefined && {
            oneTimeWebhookUrl: updated.oneTimeWebhookUrl,
          }),
        };
      } catch (error: unknown) {
        if (
          error instanceof RoutineServiceError &&
          (error.code === "version_conflict" || error.code === "routine_not_found")
        ) {
          const staleReason = "Stale request · already changed in Bot settings";
          store.settleProposal(proposal.id, "stale", now, staleReason);
          return { ok: false, reason: "stale", staleReason };
        }
        throw error;
      }
    }

    if (data.action === "toggle") {
      const current = store.getRoutine(data.routineId);
      if (!current || current.version !== data.expectedVersion) {
        const staleReason = "Stale request · already changed in Bot settings";
        store.settleProposal(proposal.id, "stale", now, staleReason);
        return { ok: false, reason: "stale", staleReason };
      }
      const toggled = runtime.crud.toggleRoutine({
        routineId: data.routineId,
        enabled: data.enabled,
        expectedVersion: data.expectedVersion,
      });
      store.settleProposal(proposal.id, "applied", now);
      return { ok: true, action: "toggle", routine: toggled, routineId: toggled.id };
    }

    const current = store.getRoutine(data.routineId);
    if (!current || current.version !== data.expectedVersion) {
      const staleReason = "Stale request · already changed in Bot settings";
      store.settleProposal(proposal.id, "stale", now, staleReason);
      return { ok: false, reason: "stale", staleReason };
    }
    await runtime.crud.deleteRoutine({
      routineId: data.routineId,
      expectedVersion: data.expectedVersion,
    });
    store.settleProposal(proposal.id, "applied", now);
    return { ok: true, action: "delete", routineId: data.routineId };
  }

  function rejectProposalByCardId(cardId: string): boolean {
    const proposal = store.getProposalByCardId(cardId);
    if (!proposal || proposal.status !== "pending") return false;
    store.settleProposal(proposal.id, "rejected", clock());
    return true;
  }

  function claimProposalWebhookUrl(cardId: string): {
    readonly oneTimeWebhookUrl: string | null;
    readonly routineId: string | null;
  } {
    const entry = pendingProposalUrls.get(cardId);
    if (!entry) return { oneTimeWebhookUrl: null, routineId: null };
    pendingProposalUrls.delete(cardId);
    return {
      oneTimeWebhookUrl: entry.oneTimeWebhookUrl,
      routineId: entry.routineId,
    };
  }

  // ---- Stage 6 Migration Helpers (`SIGO-379` `BotMigrationBundle`) ----

  return {
    proposeCreate,
    proposeUpdate,
    proposeDelete,
    applyProposalByCardId,
    rejectProposalByCardId,
    claimProposalWebhookUrl,
  };
}
