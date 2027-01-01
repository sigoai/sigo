// Messages of the owner that the computer has and that no model can answer now (ADR-0133). The Runtime
// owns what they wait for, and goes on with them once when it is over.
import { z } from "zod";

import { BOT_CODING_PLANS, type BotCodingPlan } from "./model-readiness-schemas.ts";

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
  | { readonly kind: "paused" };

export interface WaitingMessage {
  /** The item of the message. */
  readonly id: string;
  /** Nothing was done for it yet, so its words can still change. Canceling stops work that began. */
  readonly canEdit: boolean;
}

/** The messages that one turn will answer. A conversation has more than one only while one `asks`. */
export interface WaitingMessages {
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
  readonly messages: readonly WaitingMessage[];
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
]);

export const waitingMessagesSchema: z.ZodType<WaitingMessages> = z.object({
  turnId: z.string().min(1).max(128),
  reason: waitReasonSchema,
  asks: z.boolean(),
  since: z.number().int(),
  messages: z.array(z.object({ id: z.string().min(1).max(128), canEdit: z.boolean() })),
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

/** What the messages wait for, in the words of the line under them (design decision 0272). */
export function waitReasonWords(
  reason: WaitReason,
  {
    botName,
    planName,
    backAt,
  }: {
    readonly botName: string;
    readonly planName: (codingPlan: BotCodingPlan) => string;
    /** `14:30`, or on another day `on Thursday at 9:00`. */
    readonly backAt: (resetsAt: number) => string;
  },
): string {
  switch (reason.kind) {
    case "limit": {
      const whose = reason.codingPlan ? `your ${planName(reason.codingPlan)} plan` : "its provider";
      if (reason.resetsAt === undefined) return `Waits for ${whose}`;
      const back = backAt(reason.resetsAt);
      return `Waits for ${whose}, back ${back.startsWith("on ") ? back : `at ${back}`}`;
    }
    case "sign_in":
      return `Waits until you sign in to ${planName(reason.codingPlan)}`;
    case "not_installed":
    case "no_model":
    case "key_rejected":
    case "no_credit":
      return `Waits until ${botName} has a model`;
    case "paused":
      return `Waits until you resume ${botName}`;
  }
}

/** The wait of a message, or none when the Bot has it. */
export function waitOfMessage(
  waits: readonly WaitingMessages[] | undefined,
  itemId: string,
): WaitingMessages | undefined {
  return waits?.find(({ messages }) => messages.some(({ id }) => id === itemId));
}
