import { randomUUID } from "node:crypto";

import { defineBotTool, defineBotToolPack, type BotToolPack } from "@sigo/bot-tooling";
import { z } from "zod";

import { countMemoryNotes, type BotActivityEntry, type BotTask } from "../contract.ts";
import type { BotFileStore } from "../infrastructure/bot-file-store.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";

/** Tool pack name registered with the brain engine for core Bot memory & materials tools. */
export const BOT_CORE_TOOL_PACK_NAME = "bot-core" as const;

export interface BotCoreToolPackDeps {
  readonly store: BotStore;
  readonly files: BotFileStore;
  readonly now?: () => number;
  readonly onMemoryUpdated?: (
    botId: string,
    receipt: Extract<BotActivityEntry, { kind: "memory_receipt" }>,
  ) => void | Promise<void>;
  readonly onCreateTask?: (input: {
    readonly botId: string;
    readonly title: string;
    readonly acceptanceCriteria?: readonly string[] | undefined;
    readonly command?: string | undefined;
  }) => Promise<BotTask | undefined>;
}

/**
 * Core Bot tool pack providing `bot_update_memory` (untainted user-turn writes to `MEMORY.md`
 * with collapsed activity receipts) and `bot_read_materials` (reading `SOUL.md` / `MEMORY.md`).
 */
export function createBotCoreToolPack(deps: BotCoreToolPackDeps): BotToolPack {
  const clock = deps.now ?? (() => Date.now());

  const updateMemoryTool = defineBotTool({
    name: "bot_update_memory",
    description:
      "Append a durable user preference, rule, or learned note to this Bot's MEMORY.md during an untainted turn.",
    inputSchema: z.object({
      entry: z.string().trim().min(1).max(2000),
      summary: z.string().trim().min(1).max(200).optional(),
    }),
    effect: "own_write",
    replay: "safe",
    async execute(input, context) {
      if (context.tainted) {
        const wakeDecision =
          context.wake?.reason === "signal"
            ? context.wake.payload?.["decision"]
            : context.wake?.reason === "expired"
              ? "expired"
              : undefined;
        if (wakeDecision === "reject") {
          const note =
            typeof context.wake?.payload?.["note"] === "string" &&
            context.wake.payload["note"].trim().length > 0
              ? ` (${context.wake.payload["note"].trim()})`
              : "";
          return {
            text: `MEMORY.md update was declined by the user${note}.`,
            isError: true,
          };
        }
        if (wakeDecision === "expired") {
          return {
            text: "MEMORY.md update proposal expired without approval.",
            isError: true,
          };
        }
        if (wakeDecision !== "approve") {
          return {
            text: "Refused MEMORY.md write because this turn is tainted by untrusted external content; human approval via Decision card is required.",
            isError: true,
          };
        }
      }
      const existing = deps.store.getBot(context.botId);
      if (!existing) {
        return { text: `Bot "${context.botId}" does not exist.`, isError: true };
      }
      const timestamp = clock();
      const { content, addedLine } = deps.files.appendMemoryEntry(context.botId, input.entry);
      const noteCount = countMemoryNotes(content);
      deps.store.recordDocumentSaved(context.botId, "memory", "bot", timestamp, noteCount);
      const summary = input.summary ?? `Saved to MEMORY.md: ${input.entry}`;
      const receipt: Extract<BotActivityEntry, { kind: "memory_receipt" }> = {
        kind: "memory_receipt",
        id: `mem_${randomUUID().slice(0, 12)}`,
        summary,
        addedLine,
        createdAt: timestamp,
      };
      await deps.onMemoryUpdated?.(context.botId, receipt);
      return {
        text: `Updated MEMORY.md (${noteCount} notes total): ${addedLine}`,
        details: {
          document: "MEMORY.md",
          addedLine,
          noteCount,
        },
      };
    },
  });

  const readMaterialsTool = defineBotTool({
    name: "bot_read_materials",
    description: "Read this Bot's SOUL.md or MEMORY.md document from disk.",
    inputSchema: z.object({
      document: z.enum(["soul", "memory"]),
    }),
    effect: "read",
    replay: "safe",
    async execute(input, context) {
      const content = deps.files.readDocument(context.botId, input.document);
      if (content === undefined) {
        return {
          text: `${input.document === "soul" ? "SOUL.md" : "MEMORY.md"} is empty.`,
        };
      }
      return { text: content };
    },
  });

  const createTaskTool = defineBotTool({
    name: "bot_create_task",
    description:
      "Create a numbered Bot task (#N) with acceptance criteria and start a coding session for it.",
    inputSchema: z.object({
      title: z.string().trim().min(1).max(200),
      acceptanceCriteria: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
      command: z.string().trim().min(1).max(1000).optional(),
    }),
    effect: "own_write",
    replay: "safe",
    async execute(input, context) {
      if (!deps.onCreateTask) {
        return { text: "Task creation is not configured on this environment.", isError: true };
      }
      const task = await deps.onCreateTask({
        botId: context.botId,
        title: input.title,
        ...(input.acceptanceCriteria !== undefined && {
          acceptanceCriteria: input.acceptanceCriteria,
        }),
        ...(input.command !== undefined && { command: input.command }),
      });
      if (!task) {
        return { text: `Could not create task for Bot "${context.botId}".`, isError: true };
      }
      return {
        text: `Created task #${task.number}: ${task.title}`,
        details: {
          taskId: task.id,
          taskNumber: task.number,
          status: task.status,
        },
      };
    },
  });

  return defineBotToolPack({
    name: BOT_CORE_TOOL_PACK_NAME,
    description: "Core Bot materials, MEMORY.md, and task management tools.",
    instructions:
      "Use bot_update_memory when the user asks you to remember a rule, convention, or preference. Use bot_create_task when the user assigns concrete engineering work.",
    tools: [updateMemoryTool, readMaterialsTool, createTaskTool],
  });
}
