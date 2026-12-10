import { z } from "zod";

// Unified conversation entry (ADR-0012). Every kind carries `text`, so one rule can cut any entry that would not fit
// in a frame. Tool calls and their results arrive as separate entries, as the agent writes them, and pair by
// `toolUseId`; a call with no result yet is still running.

const idSchema: z.ZodString = z.string().min(1).max(256);
const atSchema: z.ZodOptional<z.ZodString> = z.string().max(64).optional();

/**
 * Output tokens the agent reported for the model message this entry came from. One message can span several entries
 * (and transcript records), each repeating the same count, so totals count each `message` once (decision 0093).
 */
const usageSchema: z.ZodOptional<z.ZodObject<{ message: z.ZodString; output: z.ZodNumber }>> = z
  .object({ message: idSchema, output: z.number().int().nonnegative().max(1_000_000_000) })
  .optional();

/**
 * Messages: user turns, assistant text, the agent's compaction summary, and `new_conversation` where the agent moved to
 * another conversation (`/clear`, resume) while Chat was open; its `text` is empty and `at` is when Chat saw it.
 */
const messageEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodEnum<{
    user: "user";
    assistant: "assistant";
    compaction: "compaction";
    new_conversation: "new_conversation";
  }>;
  text: z.ZodString;
  at: z.ZodOptional<z.ZodString>;
  usage: typeof usageSchema;
}> = z.object({
  /** Stable source ID (transcript record uuid) used for incremental deduplication. */
  id: idSchema,
  kind: z.enum(["user", "assistant", "compaction", "new_conversation"]),
  text: z.string(),
  at: atSchema,
  usage: usageSchema,
});

const thinkingEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"thinking">;
  text: z.ZodString;
  at: z.ZodOptional<z.ZodString>;
  usage: typeof usageSchema;
}> = z.object({
  id: idSchema,
  kind: z.literal("thinking"),
  /** Empty when the agent keeps its thinking private (only a signature is stored). */
  text: z.string(),
  at: atSchema,
  usage: usageSchema,
});

/** What a tool does, for its icon and body (decision 0088); tools Sigo does not know are `other`. */
export const conversationToolKindSchema: z.ZodEnum<{
  command: "command";
  file: "file";
  edit: "edit";
  search: "search";
  other: "other";
}> = z.enum(["command", "file", "edit", "search", "other"]);
export type ConversationToolKind = z.infer<typeof conversationToolKindSchema>;

const toolCallEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"tool_call">;
  toolUseId: z.ZodString;
  tool: typeof conversationToolKindSchema;
  name: z.ZodString;
  text: z.ZodString;
  scope: z.ZodOptional<z.ZodString>;
  file: z.ZodOptional<z.ZodString>;
  input: z.ZodOptional<z.ZodArray<z.ZodObject<{ key: z.ZodString; value: z.ZodString }>>>;
  at: z.ZodOptional<z.ZodString>;
  usage: typeof usageSchema;
}> = z.object({
  id: idSchema,
  kind: z.literal("tool_call"),
  toolUseId: idSchema,
  tool: conversationToolKindSchema,
  /** The agent's own tool name, such as `Bash` or an MCP tool. */
  name: z.string().max(256),
  /** What it acts on: the command line, file path, search pattern or query; empty when there is none. */
  text: z.string(),
  /** Where a search looks. */
  scope: z.string().max(4096).optional(),
  /** Absolute path of the file a file or edit tool acted on, so Chat can open it in the file peek. */
  file: z.string().max(4096).optional(),
  /** Input of an `other` tool as key/value lines, each value cut short. */
  input: z
    .array(z.object({ key: z.string().max(256), value: z.string().max(4096) }))
    .max(16)
    .optional(),
  at: atSchema,
  usage: usageSchema,
});

/** One hunk of a file edit, lines prefixed with ` `, `-` or `+` as in a unified diff. */
const toolHunkSchema: z.ZodObject<{
  oldStart: z.ZodNumber;
  newStart: z.ZodNumber;
  lines: z.ZodArray<z.ZodString>;
}> = z.object({
  oldStart: z.number().int().min(0),
  newStart: z.number().int().min(0),
  lines: z.array(z.string()),
});

const toolResultEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"tool_result">;
  toolUseId: z.ZodString;
  status: z.ZodEnum<{ done: "done"; failed: "failed"; interrupted: "interrupted" }>;
  text: z.ZodString;
  lineCount: z.ZodNumber;
  exitCode: z.ZodOptional<z.ZodNumber>;
  firstLine: z.ZodOptional<z.ZodNumber>;
  totalLines: z.ZodOptional<z.ZodNumber>;
  hunks: z.ZodOptional<z.ZodArray<typeof toolHunkSchema>>;
  added: z.ZodOptional<z.ZodNumber>;
  removed: z.ZodOptional<z.ZodNumber>;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: idSchema,
  kind: z.literal("tool_result"),
  toolUseId: idSchema,
  status: z.enum(["done", "failed", "interrupted"]),
  /** Output, file excerpt or error, already cut to the lines Chat keeps. */
  text: z.string(),
  /** Lines the tool produced before Chat cut them. */
  lineCount: z.number().int().min(0),
  exitCode: z.number().int().optional(),
  /** File excerpts: number of the first line in `text`, and of lines in the whole file. */
  firstLine: z.number().int().min(1).optional(),
  totalLines: z.number().int().min(0).optional(),
  /** File edits: the change, cut like `text`; `added` / `removed` count the whole change. */
  hunks: z.array(toolHunkSchema).optional(),
  added: z.number().int().min(0).optional(),
  removed: z.number().int().min(0).optional(),
  at: atSchema,
});

/** A slash or `!` command the user ran, as typed: `/model opus`, `!ls` (decision 0089). */
const commandEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"command">;
  text: z.ZodString;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({ id: idSchema, kind: z.literal("command"), text: z.string(), at: atSchema });

/** What a command printed, written right after it. */
const commandOutputEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"command_output">;
  text: z.ZodString;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({ id: idSchema, kind: z.literal("command_output"), text: z.string(), at: atSchema });

/**
 * Something the agent was told rather than the user wrote, drawn as a quiet row: a background task it started has
 * finished (decision 0089). `text` is the agent's one-line summary; `tone` is how the task ended. `midTurn`: it arrived
 * while the agent was working, so it belongs to that turn instead of starting one.
 */
const noticeEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"notice">;
  text: z.ZodString;
  tone: z.ZodEnum<{ done: "done"; failed: "failed"; stopped: "stopped" }>;
  midTurn: z.ZodOptional<z.ZodBoolean>;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: idSchema,
  kind: z.literal("notice"),
  text: z.string(),
  tone: z.enum(["done", "failed", "stopped"]),
  midTurn: z.boolean().optional(),
  at: atSchema,
});

export const conversationEntrySchema: z.ZodDiscriminatedUnion<
  [
    typeof messageEntrySchema,
    typeof thinkingEntrySchema,
    typeof toolCallEntrySchema,
    typeof toolResultEntrySchema,
    typeof noticeEntrySchema,
    typeof commandEntrySchema,
    typeof commandOutputEntrySchema,
  ]
> = z.discriminatedUnion("kind", [
  messageEntrySchema,
  thinkingEntrySchema,
  toolCallEntrySchema,
  toolResultEntrySchema,
  noticeEntrySchema,
  commandEntrySchema,
  commandOutputEntrySchema,
]);
export type ConversationEntry = z.infer<typeof conversationEntrySchema>;
