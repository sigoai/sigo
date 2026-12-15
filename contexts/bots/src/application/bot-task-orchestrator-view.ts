import type { DecisionCard } from "@sigo/decision-protocol";
import type { QuickReplySequenceKey } from "@sigo/terminals/contract";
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

/** What a settled card presses and types in its Run's terminal: keys first, one at a time, then a line of text. */
export interface RunAnswer {
  readonly keys?: readonly QuickReplySequenceKey[] | undefined;
  readonly text?: string | undefined;
}

/**
 * How a settled card answers its Run (decision 0141): with the agent's own keys when its adapter named them, else
 * typed text plus Enter, as before.
 */
export function answerToRun(
  card: BotDecisionCardView,
  answer: BotDecisionAnswer,
): RunAnswer | null {
  if (card.kind === "question") {
    const parsed = questionDecisionAnswerSchema.safeParse(answer);
    if (!parsed.success) return null;
    const { options, questions, start = [], next = [], submit = [] } = card.payload;
    const reply = parsed.data;
    if (reply.kind === "picks") {
      if (!questions) return null;
      const keys = questions.flatMap((question, index) => {
        const picked = question.options.filter((option) =>
          reply.picks[index]?.includes(option.key),
        );
        return [
          ...picked.flatMap((option) => option.keys ?? []),
          ...(question.multiple ? next : []),
        ];
      });
      return { keys: [...start, ...keys, ...submit] };
    }
    if (reply.kind === "option") {
      const keys = options.find((option) => option.key === reply.optionKey)?.keys;
      return keys ? { keys } : { text: reply.optionKey };
    }
    // A typed reply goes where the agent takes one: its `Other`, else after declining its prompt or questions.
    const typed =
      options.find((option) => option.typed) ?? options.find((option) => option.key === "esc");
    if (typed?.keys) return { keys: typed.keys, text: reply.text };
    return questions ? { keys: ["esc"], text: reply.text } : { text: reply.text };
  }
  if (card.kind === "guardrail") {
    const parsed = guardrailDecisionAnswerSchema.safeParse(answer);
    if (!parsed.success) return null;
    const { approveKeys, declineKeys } = card.payload;
    if (parsed.data.decision === "approve")
      return approveKeys ? { keys: approveKeys } : { text: "y" };
    const note = parsed.data.note;
    if (declineKeys) return { keys: declineKeys, ...(note && { text: note }) };
    return { text: note ? `n\n${note}` : "n" };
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
