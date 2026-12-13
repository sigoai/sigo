import type { DecisionCard } from "@sigo/decision-protocol";
import { z } from "zod";

import {
  botDecisionCardViewSchema,
  createDefaultBotGuardrails,
  guardrailDecisionAnswerSchema,
  questionDecisionAnswerSchema,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotGuardrailRule,
} from "../contract.ts";

const taskIdsPayloadSchema = z.object({
  taskId: z.string().optional(),
  taskNumber: z.number().optional(),
});

export function extractTaskIds(payload: unknown): { taskId?: string; taskNumber?: number } {
  const parsed = taskIdsPayloadSchema.safeParse(payload);
  if (!parsed.success) return {};
  return {
    ...(parsed.data.taskId !== undefined && { taskId: parsed.data.taskId }),
    ...(parsed.data.taskNumber !== undefined && { taskNumber: parsed.data.taskNumber }),
  };
}

/** Convert an underlying `@sigo/decision-protocol` record to a typed `BotDecisionCardView`. */
export function toDecisionCardView(
  card: DecisionCard,
  staleReasons?: ReadonlyMap<string, string>,
): BotDecisionCardView {
  const { taskId, taskNumber } = extractTaskIds(card.payload);
  const staleReason =
    staleReasons?.get(card.id) ??
    (card.status === "expired"
      ? "Expired · premise is no longer active"
      : card.status === "superseded"
        ? (card.supersededBy ?? "Stale request · superseded by a newer update")
        : undefined);
  return botDecisionCardViewSchema.parse({
    id: card.id,
    botId: card.scopeId,
    ...(taskId !== undefined && { taskId }),
    ...(taskNumber !== undefined && { taskNumber }),
    kind: card.kind,
    status: card.status,
    version: card.version,
    payload: card.payload,
    ...(card.answer !== undefined && { answer: card.answer }),
    ...(card.answeredBy !== undefined && { answeredBy: card.answeredBy }),
    ...(staleReason !== undefined && { staleReason }),
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    ...(card.expiresAt !== undefined && { expiresAt: card.expiresAt }),
    ...(card.settledAt !== undefined && { settledAt: card.settledAt }),
  });
}

export function answerToTerminalText(
  card: BotDecisionCardView,
  answer: BotDecisionAnswer,
): string | null {
  if (card.kind === "question") {
    const parsed = questionDecisionAnswerSchema.safeParse(answer);
    if (!parsed.success) return null;
    return parsed.data.kind === "option" ? parsed.data.optionKey : parsed.data.text;
  }
  if (card.kind === "guardrail") {
    const parsed = guardrailDecisionAnswerSchema.safeParse(answer);
    if (!parsed.success) return null;
    if (parsed.data.decision === "approve") return "y";
    return parsed.data.note ? `n\n${parsed.data.note}` : "n";
  }
  return null;
}

export function defaultDecisionTitle(card: BotDecisionCardView): string {
  return card.payload.title;
}

/** Merge incoming policy guardrails ensuring the 3 defaults always stay nonDelegable. */
export function normalizeGuardrails(
  incoming: readonly BotGuardrailRule[],
): readonly BotGuardrailRule[] {
  const defaults = createDefaultBotGuardrails();
  const byId = new Map<string, BotGuardrailRule>();
  for (const rule of defaults) byId.set(rule.id, rule);
  for (const rule of incoming) {
    byId.set(rule.id, { ...rule, nonDelegable: true });
  }
  return [...byId.values()];
}
