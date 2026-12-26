import { z } from "zod";

import { botDecisionCardViewSchema, type BotDecisionCardView } from "./decision-card-schemas.ts";
import type { BotAvatar } from "./presets.ts";
import {
  botTaskStatusSchema,
  botTaskWaitingReasonSchema,
  botTerminalRefSchema,
  type BotTask,
  type BotTaskStatus,
  type BotTaskWaitingReason,
  type BotTerminalRef,
} from "./task-schemas.ts";

// ---- Inbox Projection Types & Pure Helpers (Decision 0049) ----

export type BotInboxGroup = "attention" | "active" | "done";

export interface BotTaskInboxEntry {
  readonly kind: "bot_task";
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly botAvatar: BotAvatar;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly title: string;
  readonly status: BotTaskStatus;
  readonly waitingReason?: BotTaskWaitingReason | undefined;
  readonly inboxGroup: BotInboxGroup;
  readonly unread: boolean;
  readonly since: number;
  readonly updatedAt: number;
  readonly pendingCard?: BotDecisionCardView | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
}

/** What a Local Task asks its owner. */
export type LocalTaskWait = "review" | "failure" | "kept_worktree" | "question" | "guardrail";

/** A Local Task that waits for its owner. The Bot list has the name and picture of the Bot. */
export interface LocalTaskInboxEntry {
  readonly taskId: string;
  readonly botId: string;
  readonly title: string;
  readonly waitsFor: LocalTaskWait;
  readonly since: number;
}

export const localTaskInboxEntrySchema: z.ZodType<LocalTaskInboxEntry> = z.object({
  taskId: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  title: z.string(),
  waitsFor: z.enum(["review", "failure", "kept_worktree", "question", "guardrail"]),
  since: z.number().int(),
});

export const botTaskInboxEntrySchema: z.ZodType<BotTaskInboxEntry> = z.object({
  kind: z.literal("bot_task"),
  environmentId: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  botName: z.string().min(1).max(80),
  botAvatar: z.object({
    seed: z.number().int().min(1).max(9999),
    tone: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  }),
  taskId: z.string().min(1).max(128),
  taskNumber: z.number().int().positive(),
  title: z.string().min(1).max(200),
  status: botTaskStatusSchema,
  waitingReason: botTaskWaitingReasonSchema.optional(),
  inboxGroup: z.enum(["attention", "active", "done"]),
  unread: z.boolean(),
  since: z.number().int(),
  updatedAt: z.number().int(),
  pendingCard: botDecisionCardViewSchema.optional(),
  terminalRef: botTerminalRefSchema.optional(),
});

/**
 * Map a BotTask status into its Inbox group per Decision 0049:
 * - `needs_you` -> `"attention"` (`Needs you`)
 * - `in_progress` | `waiting` -> `"active"` (`In progress`)
 * - unread `done` -> `"done"` (`Done`)
 * - `planned`, `canceled`, `failed` (without active escalation), read `done` -> omitted (`null`)
 */
export function botTaskInboxGroup(task: Pick<BotTask, "status" | "read">): BotInboxGroup | null {
  switch (task.status) {
    case "needs_you":
      return "attention";
    case "in_progress":
    case "waiting":
      return "active";
    case "done":
      return task.read ? null : "done";
    case "planned":
    case "canceled":
    case "failed":
      return null;
  }
}

const INBOX_GROUP_ORDER: Readonly<Record<BotInboxGroup, number>> = {
  attention: 0,
  active: 1,
  done: 2,
};

/**
 * Project active BotTasks into single-row Inbox entries in canonical group order
 * (`Needs you`, `In progress` including `Waiting`, unread `Done`), never listing child Runs.
 */
export function projectBotTasksToInbox(
  bots: readonly {
    readonly id: string;
    readonly environmentId: string;
    readonly name: string;
    readonly avatar: BotAvatar;
  }[],
  tasks: readonly BotTask[],
  pendingCards: readonly BotDecisionCardView[],
): BotTaskInboxEntry[] {
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const cardByTaskId = new Map<string, BotDecisionCardView>();
  for (const card of pendingCards) {
    if (card.status === "pending" && card.taskId && !cardByTaskId.has(card.taskId)) {
      cardByTaskId.set(card.taskId, card);
    }
  }

  const entries: BotTaskInboxEntry[] = [];
  for (const task of tasks) {
    const group = botTaskInboxGroup(task);
    if (!group) continue;
    const bot = botById.get(task.botId);
    if (!bot) continue;
    const pendingCard = cardByTaskId.get(task.id);
    entries.push({
      kind: "bot_task",
      environmentId: bot.environmentId,
      botId: bot.id,
      botName: bot.name,
      botAvatar: bot.avatar,
      taskId: task.id,
      taskNumber: task.number,
      title: task.title,
      status: task.status,
      ...(task.waitingReason !== undefined && { waitingReason: task.waitingReason }),
      inboxGroup: group,
      unread: !task.read || group === "attention",
      since: pendingCard?.createdAt ?? task.updatedAt,
      updatedAt: task.updatedAt,
      ...(pendingCard !== undefined && { pendingCard }),
      ...(task.activeTerminal !== undefined && { terminalRef: task.activeTerminal }),
    });
  }

  entries.sort((a, b) => {
    const groupDiff = INBOX_GROUP_ORDER[a.inboxGroup] - INBOX_GROUP_ORDER[b.inboxGroup];
    if (groupDiff !== 0) return groupDiff;
    return b.updatedAt - a.updatedAt || b.taskNumber - a.taskNumber;
  });
  return entries;
}

/** Group tasks for the right-hand Bot Home `Tasks` tab per Decision 0051. */
export interface BotHomeTaskGroups {
  readonly needsYou: readonly BotTask[];
  readonly inProgress: readonly BotTask[];
  readonly planned: readonly BotTask[];
  readonly done: readonly BotTask[];
}

export function groupBotTasksForHome(tasks: readonly BotTask[]): BotHomeTaskGroups {
  const needsYou: BotTask[] = [];
  const inProgress: BotTask[] = [];
  const planned: BotTask[] = [];
  const done: BotTask[] = [];
  for (const task of tasks) {
    switch (task.status) {
      case "needs_you":
        needsYou.push(task);
        break;
      case "in_progress":
      case "waiting":
        inProgress.push(task);
        break;
      case "planned":
        planned.push(task);
        break;
      case "done":
        done.push(task);
        break;
      case "failed":
      case "canceled":
        break;
    }
  }
  return { needsYou, inProgress, planned, done };
}

/** Format a single-line collapsed summary for a settled DecisionCard (Decision 0050). */
export function formatDecisionResolvedLine(
  card: BotDecisionCardView,
  currentDeviceLabel?: string,
): { readonly text: string; readonly elsewhere: boolean } {
  const actor = card.answeredBy?.trim();
  const elsewhere = Boolean(
    actor &&
    actor !== "You" &&
    currentDeviceLabel !== undefined &&
    actor.toLowerCase() !== currentDeviceLabel.trim().toLowerCase(),
  );
  const onDevice = elsewhere && actor ? ` on ${actor}` : "";

  switch (card.kind) {
    case "question": {
      const answer = card.answer;
      const reply =
        answer?.kind === "option"
          ? answer.label
          : answer?.kind === "text"
            ? answer.text
            : answer?.kind === "picks"
              ? // Several questions: each one's picked labels, in question order.
                (card.payload.questions ?? [])
                  .map((question, index) =>
                    question.options
                      .filter((option) => answer.picks[index]?.includes(option.key))
                      .map((option) => option.label)
                      .join(", "),
                  )
                  .join("; ")
              : "";
      if (elsewhere && actor) {
        return { text: reply ? `Replied on ${actor}: ${reply}` : `Replied on ${actor}`, elsewhere };
      }
      return { text: reply ? `You replied: ${reply}` : "You replied", elsewhere: false };
    }
    case "guardrail": {
      if (card.answer?.decision === "reject") {
        const note = card.answer.note?.trim();
        if (elsewhere && actor) {
          return {
            text: note ? `Declined on ${actor}: ${note}` : `Declined on ${actor}`,
            elsewhere,
          };
        }
        return { text: note ? `You declined: ${note}` : "You declined", elsewhere: false };
      }
      return {
        text: elsewhere ? `Approved${onDevice}` : `You approved ${card.payload.title}`,
        elsewhere,
      };
    }
    case "delivery": {
      if (card.answer?.decision === "request_changes") {
        const note = card.answer.note.trim();
        if (elsewhere && actor) {
          return {
            text: note ? `Requested changes on ${actor}: ${note}` : `Requested changes on ${actor}`,
            elsewhere,
          };
        }
        return {
          text: note ? `You requested changes: ${note}` : "You requested changes",
          elsewhere: false,
        };
      }
      const prSuffix = card.payload.prLabel ? ` · ${card.payload.prLabel} merged to main` : "";
      return {
        text: elsewhere ? `Approved the merge${onDevice}` : `You approved the merge${prSuffix}`,
        elsewhere,
      };
    }
    case "error": {
      if (card.answer?.decision === "retry") {
        return {
          text: elsewhere && actor ? `Retried on ${actor}` : "You retried the message",
          elsewhere,
        };
      }
      if (card.answer?.decision === "dismiss") {
        return {
          text: elsewhere && actor ? `Dismissed on ${actor}` : "You dismissed it",
          elsewhere,
        };
      }
      if (card.answer?.decision === "cancel_task") {
        return {
          text: elsewhere ? `Canceled the task${onDevice}` : "You canceled the task",
          elsewhere,
        };
      }
      return {
        text: elsewhere ? `Sent new direction${onDevice}` : "You sent a new direction",
        elsewhere,
      };
    }
    case "setting": {
      if (card.answer?.decision === "later") {
        return { text: elsewhere ? `Deferred${onDevice}` : "Deferred for later", elsewhere };
      }
      return {
        text: elsewhere ? `Updated setting${onDevice}` : `Applied ${card.payload.title}`,
        elsewhere,
      };
    }
  }
}

/** Human-readable waiting tag for the Bot Home `Tasks` list. */
export function formatTaskWaitingTag(reason?: BotTaskWaitingReason): string {
  switch (reason) {
    case "ci":
      return "Waiting CI";
    case "review":
      return "Waiting review";
    case "local_release":
      return "Waiting local";
    case "quota":
      return "Waiting quota";
    default:
      return "Waiting";
  }
}
