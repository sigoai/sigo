import { z } from "zod";

// Typed results of `SigoChat` actions, as `sigo-conversation-client` serializes them.

/** The action did not happen: `title` says so, and `message` says why or names the next step. */
function failure<const Reasons extends readonly [string, ...string[]]>(reasons: Reasons) {
  return z.object({
    status: z.literal("failed"),
    reason: z.enum(reasons),
    title: z.string(),
    message: z.string(),
  });
}

const sendOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("sent") }),
  z.object({ status: z.literal("has_draft") }),
  failure(["blocked", "forbidden", "unavailable", "not_open", "has_draft", "unknown"]),
]);

const answerOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("answered") }),
  failure(["stale", "forbidden", "unavailable", "not_open", "unknown"]),
]);

const stopOutcomeSchema = z.discriminatedUnion("status", [
  /** `handedBack` is the message the agent put back because Stop came before its answer. */
  z.object({ status: z.literal("stopped"), handedBack: z.string().nullable() }),
  failure(["not_stopped", "forbidden", "unavailable", "not_open", "unknown"]),
]);

const configOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("set") }),
  failure(["forbidden", "unavailable", "not_open", "failed", "unknown"]),
]);

const imageFailureSchema = failure(["forbidden", "invalid", "unavailable", "not_open", "failed"]);
const imageOutcomeSchema = z.discriminatedUnion("status", [
  /** `path` is quoted for the terminal's shell already. */
  z.object({ status: z.literal("uploaded"), path: z.string() }),
  z.object({ status: z.literal("cancelled") }),
  imageFailureSchema,
]);

export type ChatSendOutcome = z.infer<typeof sendOutcomeSchema>;
export type ChatAnswerOutcome = z.infer<typeof answerOutcomeSchema>;
export type ChatStopOutcome = z.infer<typeof stopOutcomeSchema>;
export type ChatConfigOutcome = z.infer<typeof configOutcomeSchema>;
export type ChatImageFailure = z.infer<typeof imageFailureSchema>;
export type ChatImageOutcome = z.infer<typeof imageOutcomeSchema>;

export function parseSendOutcome(json: string): ChatSendOutcome {
  return sendOutcomeSchema.parse(JSON.parse(json));
}

export function parseAnswerOutcome(json: string): ChatAnswerOutcome {
  return answerOutcomeSchema.parse(JSON.parse(json));
}

export function parseStopOutcome(json: string): ChatStopOutcome {
  return stopOutcomeSchema.parse(JSON.parse(json));
}

export function parseConfigOutcome(json: string): ChatConfigOutcome {
  return configOutcomeSchema.parse(JSON.parse(json));
}

export function parseImageOutcome(json: string): ChatImageOutcome {
  return imageOutcomeSchema.parse(JSON.parse(json));
}
