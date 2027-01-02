// Messages of the owner that the computer has and that no model can answer now (ADR-0133). The Runtime
// owns what they wait for, and goes on with them once when it is over.
import { z } from "zod";

import { WAITS_FOR_ROOM_LINE } from "./conversation-copy.ts";
import {
  BOT_CODING_PLANS,
  type BotCodingPlan,
  type BotModelReadiness,
} from "./model-readiness-schemas.ts";

export type WaitReason =
  /** The coding plan is used up. Without one, the provider of the API key limits requests. */
  | {
      readonly kind: "limit";
      readonly codingPlan?: BotCodingPlan | undefined;
      /** Only when the provider said when it ends. */
      readonly resetsAt?: number | undefined;
    }
  | { readonly kind: "sign_in"; readonly codingPlan: BotCodingPlan }
  | { readonly kind: "not_installed"; readonly codingPlan: BotCodingPlan }
  | { readonly kind: "no_model" }
  | { readonly kind: "key_rejected" }
  | { readonly kind: "no_credit"; readonly providerName: string }
  | { readonly kind: "paused" }
  /** The conversation was full. Only messages that `asks` is about say so. */
  | { readonly kind: "room" }
  /** The Bot answered something else. Only messages that `asks` is about say so. */
  | { readonly kind: "its_turn" };

export interface HeldMessage {
  /** The item of the message. */
  readonly id: string;
  /** Nothing was done for it yet, so its words can still change. Canceling stops work that began. */
  readonly canEdit: boolean;
  /** `false` when it came while its turn worked and the model has read it. */
  readonly canCancel: boolean;
}

/** The messages that one turn will answer. A conversation has more than one only while one `asks`. */
export interface BotMessageWait {
  readonly turnId: string;
  readonly reason: WaitReason;
  /**
   * The reason is over, and the messages are more than six hours old. Nothing is answered until the
   * owner says that they are still wanted, writes other words or cancels them.
   */
  readonly asks: boolean;
  /** Since when the oldest of them waits. */
  readonly since: number;
  /** Oldest first. */
  readonly messages: readonly HeldMessage[];
}

const plan = z.enum(BOT_CODING_PLANS);

const waitReasonSchema: z.ZodType<WaitReason> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("limit"),
    codingPlan: plan.optional(),
    resetsAt: z.number().int().positive().optional(),
  }),
  z.object({ kind: z.literal("sign_in"), codingPlan: plan }),
  z.object({ kind: z.literal("not_installed"), codingPlan: plan }),
  z.object({ kind: z.literal("no_model") }),
  z.object({ kind: z.literal("key_rejected") }),
  z.object({ kind: z.literal("no_credit"), providerName: z.string() }),
  z.object({ kind: z.literal("paused") }),
  z.object({ kind: z.literal("room") }),
  z.object({ kind: z.literal("its_turn") }),
]);

export const botMessageWaitSchema: z.ZodType<BotMessageWait> = z.object({
  turnId: z.string().min(1).max(128),
  reason: waitReasonSchema,
  asks: z.boolean(),
  since: z.number().int(),
  messages: z.array(
    z.object({ id: z.string().min(1).max(128), canEdit: z.boolean(), canCancel: z.boolean() }),
  ),
});

/** What the owner does with messages that wait. Words change in one message at a time. */
export type WaitingMessageChange =
  /** Holds it back while its words change. Good for two minutes, so it is said again meanwhile. */
  | { readonly kind: "start_edit"; readonly itemIds: readonly [string] }
  | { readonly kind: "end_edit"; readonly itemIds: readonly [string] }
  | { readonly kind: "edit"; readonly itemIds: readonly [string]; readonly text: string }
  | { readonly kind: "cancel"; readonly itemIds: readonly string[] }
  | { readonly kind: "undo_cancel"; readonly itemIds: readonly [string] }
  | { readonly kind: "still_wanted"; readonly itemIds: readonly string[] };

export const CODING_PLAN_NAMES: Readonly<Record<BotCodingPlan, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

/** `at 14:30`, or on another day `on Thursday at 9:00`. */
export function backAt(time: number, now: number): string {
  const [then, today] = [new Date(time), new Date(now)];
  const clock = then.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit" });
  if (then.toDateString() === today.toDateString()) return `at ${clock}`;
  const isThisWeek = time - now < 6 * 86_400_000;
  const day = isThisWeek
    ? then.toLocaleDateString("en-US", { weekday: "long" })
    : then.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `on ${day} at ${clock}`;
}

/** Whose limit it is, in a sentence. */
export function limitedPlan({
  codingPlan,
}: Extract<WaitReason, { readonly kind: "limit" }>): string {
  return codingPlan ? `your ${CODING_PLAN_NAMES[codingPlan]} plan` : "the provider of its model";
}

/** The line under messages that wait on the computer of the Bot (design decision 0272). */
export function waitReasonWords(reason: WaitReason, botName: string, now: number): string {
  switch (reason.kind) {
    case "limit": {
      const back = reason.resetsAt === undefined ? "" : `, back ${backAt(reason.resetsAt, now)}`;
      return `Waits for ${limitedPlan(reason)}${back}`;
    }
    case "sign_in":
      return `Waits until you sign in to ${CODING_PLAN_NAMES[reason.codingPlan]}`;
    case "not_installed":
    case "no_model":
    case "key_rejected":
    case "no_credit":
      return `Waits until ${botName} has a model`;
    case "paused":
      return `Waits until you resume ${botName}`;
    case "room":
      return WAITS_FOR_ROOM_LINE;
    case "its_turn":
      return "Waits for its turn";
  }
}

/** The quiet line above the message field while a limit holds and nothing waits yet. */
export function limitBeforeItWaits(
  readiness: BotModelReadiness | undefined,
  now: number = Date.now(),
): string | undefined {
  if (readiness?.state !== "limit_reached" || readiness.fix?.kind !== "wait_for_reset")
    return undefined;
  const { resetsAt } = readiness.fix;
  const until =
    resetsAt === null ? "" : ` until ${backAt(resetsAt, now).replace(/^(at|on) /u, "")}`;
  const plan =
    readiness.codingPlan && `Your ${CODING_PLAN_NAMES[readiness.codingPlan]} plan is used up`;
  return `${plan ?? "The provider of its model limits requests"}${until}. What you send waits.`;
}
