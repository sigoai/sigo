import { z } from "zod";

// Unified conversation entry (ADR-0012). Every kind carries `text`, so one rule can cut any entry that would not fit
// in a frame. Tool calls and their results arrive as separate entries, as the agent writes them, and pair by
// `toolUseId`; a call with no result yet is still running.

const idSchema: z.ZodString = z.string().min(1).max(256);
const atSchema: z.ZodOptional<z.ZodString> = z.string().max(64).optional();
/** Characters of a background subagent's result its finish notice keeps; the notice previews two lines of it. */
export const NOTICE_RESULT_MAX_CHARS: number = 2000;
/** On a subagent's own tool calls and results: the `toolUseId` of the call that started it (decision 0089). */
const parentSchema: z.ZodOptional<z.ZodString> = idSchema.optional();
const countSchema: z.ZodOptional<z.ZodNumber> = z
  .number()
  .int()
  .nonnegative()
  .max(1_000_000_000)
  .optional();

/**
 * Output tokens the agent reported for the model message this entry came from. One message can span several entries
 * (and transcript records), each repeating the same count, so totals count each `message` once (decision 0093).
 */
const usageSchema: z.ZodOptional<z.ZodObject<{ message: z.ZodString; output: z.ZodNumber }>> = z
  .object({ message: idSchema, output: z.number().int().nonnegative().max(1_000_000_000) })
  .optional();

/**
 * A chunk of a message or thinking the agent streams (a Chat bridge): its text continues the entry of the same kind
 * just before it, with no break between them.
 */
const continuesSchema: z.ZodOptional<z.ZodLiteral<true>> = z.literal(true).optional();

/** Keys an answer presses at most, one after another (decision 0131). */
export const ANSWER_MAX_KEYS = 4;

/**
 * A question the agent asks with its question tool: its short header, the question, and each option's label and
 * description. `several`: it asks more than one question or takes several answers, which only its terminal can follow.
 * An option's `keys` are what its agent's adapter says answers it, pressed in order; without them it is its number.
 * They are named keys (`1`, `shift+left`), checked against the allowlist only when sent, so a newer adapter's key does
 * not make an older client refuse the entry.
 */
const askSchema: z.ZodObject<{
  header: z.ZodOptional<z.ZodString>;
  question: z.ZodString;
  options: z.ZodArray<
    z.ZodObject<{
      label: z.ZodString;
      description: z.ZodOptional<z.ZodString>;
      keys: z.ZodOptional<z.ZodArray<z.ZodString>>;
    }>
  >;
  several: z.ZodOptional<z.ZodLiteral<true>>;
}> = z.object({
  header: z.string().max(256).optional(),
  question: z.string().max(4096),
  options: z
    .array(
      z.object({
        label: z.string().max(512),
        description: z.string().max(4096).optional(),
        keys: z.array(z.string().min(1).max(32)).min(1).max(ANSWER_MAX_KEYS).optional(),
      }),
    )
    .max(16),
  several: z.literal(true).optional(),
});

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
  continues: typeof continuesSchema;
  ask: z.ZodOptional<typeof askSchema>;
}> = z.object({
  /** Stable source ID (transcript record uuid) used for incremental deduplication. */
  id: idSchema,
  kind: z.enum(["user", "assistant", "compaction", "new_conversation"]),
  text: z.string(),
  at: atSchema,
  usage: usageSchema,
  continues: continuesSchema,
  /**
   * An assistant message that is itself the agent's question, asked without stopping for it (Codex's
   * `request_user_input_async`): it stays open while the agent's turn runs and nobody has written since.
   */
  ask: askSchema.optional(),
});

const thinkingEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"thinking">;
  text: z.ZodString;
  at: z.ZodOptional<z.ZodString>;
  usage: typeof usageSchema;
  continues: typeof continuesSchema;
}> = z.object({
  id: idSchema,
  kind: z.literal("thinking"),
  /** Empty when the agent keeps its thinking private (only a signature is stored). */
  text: z.string(),
  at: atSchema,
  usage: usageSchema,
  continues: continuesSchema,
});

/**
 * What a tool does, for its icon and body (decision 0088); `agent` starts a subagent (decision 0089); tools Sigo does
 * not know are `other`.
 */
export const conversationToolKindSchema: z.ZodEnum<{
  command: "command";
  file: "file";
  edit: "edit";
  search: "search";
  agent: "agent";
  other: "other";
}> = z.enum(["command", "file", "edit", "search", "agent", "other"]);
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
  description: z.ZodOptional<z.ZodString>;
  agentType: z.ZodOptional<z.ZodString>;
  ask: z.ZodOptional<typeof askSchema>;
  parent: typeof parentSchema;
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
  /** The agent's own one-line account of a command, such as Bash's `description`; Chat's status line names it. */
  description: z.string().max(256).optional(),
  /** The kind of subagent an `agent` tool starts, such as `Explore`; `text` is its task. */
  agentType: z.string().max(256).optional(),
  /** Claude Code's question tool (decision 0119 §6): the question as it asks it, for the request card. */
  ask: askSchema.optional(),
  parent: parentSchema,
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
  background: z.ZodOptional<z.ZodBoolean>;
  taskId: z.ZodOptional<z.ZodString>;
  toolCount: typeof countSchema;
  durationMs: typeof countSchema;
  parent: typeof parentSchema;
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
  /**
   * Started in the background (a subagent, a command, a monitor), so it is still running; its finish arrives later as
   * a notice (decisions 0089, 0121).
   */
  background: z.boolean().optional(),
  /** The background task's id, which a later call such as `TaskStop` names. */
  taskId: z.string().max(256).optional(),
  /** Subagents: tools it used and how long it ran, once it finished. */
  toolCount: countSchema,
  durationMs: countSchema,
  parent: parentSchema,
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
 * while the agent was working, so it belongs to that turn instead of starting one. A background task's finish also
 * names the call that started it (`toolUseId`); a subagent's carries its result, tool count and time.
 */
const noticeEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"notice">;
  text: z.ZodString;
  tone: z.ZodEnum<{ done: "done"; failed: "failed"; stopped: "stopped" }>;
  midTurn: z.ZodOptional<z.ZodBoolean>;
  toolUseId: z.ZodOptional<z.ZodString>;
  result: z.ZodOptional<z.ZodString>;
  toolCount: typeof countSchema;
  durationMs: typeof countSchema;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: idSchema,
  kind: z.literal("notice"),
  text: z.string(),
  tone: z.enum(["done", "failed", "stopped"]),
  midTurn: z.boolean().optional(),
  toolUseId: idSchema.optional(),
  /** Start of what the subagent reported, for a two-line preview. */
  result: z.string().max(NOTICE_RESULT_MAX_CHARS).optional(),
  toolCount: countSchema,
  durationMs: countSchema,
  at: atSchema,
});

/** Keys a Chat bridge reads to answer a permission request, one per option in the protocol's order (Quick reply keys). */
export const PERMISSION_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

/**
 * An agent asks before it runs a tool: a Chat bridge's (ACP `session/request_permission`, decision 0106), or what an
 * agent's permission hook reported (Codex, decision 0131). Chat draws it as the request card while the terminal's
 * Inbox entry waits on it; the answer is the option's key, typed into the terminal through Quick reply or at the
 * keyboard. An edit carries its change, cut like a tool result's.
 */
const permissionEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"permission">;
  toolUseId: z.ZodString;
  question: z.ZodString;
  options: z.ZodArray<
    z.ZodObject<{
      key: z.ZodEnum<{ [K in (typeof PERMISSION_KEYS)[number]]: K }>;
      text: z.ZodString;
    }>
  >;
  escape: z.ZodOptional<z.ZodString>;
  command: z.ZodOptional<z.ZodString>;
  hunks: z.ZodOptional<z.ZodArray<typeof toolHunkSchema>>;
  added: z.ZodOptional<z.ZodNumber>;
  removed: z.ZodOptional<z.ZodNumber>;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: idSchema,
  kind: z.literal("permission"),
  toolUseId: idSchema,
  question: z.string().min(1).max(1024),
  options: z
    .array(z.object({ key: z.enum(PERMISSION_KEYS), text: z.string().min(1).max(256) }))
    .min(1)
    .max(PERMISSION_KEYS.length),
  // Optional fields, which older clients drop, rather than new option keys, which they would refuse with the message.
  /** What Esc answers, when only Esc names that choice the same way every time (Codex numbers its options per case). */
  escape: z.string().min(1).max(256).optional(),
  /** The command it asks to run, shown exactly, when the conversation has no call to draw (a hook names none). */
  command: z.string().min(1).max(4096).optional(),
  hunks: z.array(toolHunkSchema).optional(),
  added: z.number().int().min(0).optional(),
  removed: z.number().int().min(0).optional(),
  at: atSchema,
});

/** Tasks a plan entry carries at most, and characters of each task's text; adapters cut longer ones. */
export const PLAN_MAX_TASKS = 50;
export const PLAN_TASK_MAX_CHARS = 256;

const planTaskSchema: z.ZodObject<{
  key: z.ZodString;
  text: z.ZodOptional<z.ZodString>;
  active: z.ZodOptional<z.ZodString>;
  status: z.ZodEnum<{ pending: "pending"; in_progress: "in_progress"; completed: "completed" }>;
}> = z.object({
  key: z.string().min(1).max(64),
  text: z.string().max(PLAN_TASK_MAX_CHARS).optional(),
  /** How the task reads while the agent works on it ("Running pnpm check"), when the agent says. */
  active: z.string().max(PLAN_TASK_MAX_CHARS).optional(),
  status: z.enum(["pending", "in_progress", "completed"]),
});

/**
 * A change to the agent's task plan (decision 0117). With `replace`, `tasks` is the whole plan in order (a Chat
 * bridge's ACP `plan` update); without it, each task updates the one with the same `key` or adds it at the end
 * (Claude Code's `TaskCreate` and `TaskUpdate`, one task at a time, with `text` only when it is known). Bounded, so it
 * has no free text to cut.
 */
const planEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"plan">;
  replace: z.ZodBoolean;
  tasks: z.ZodArray<typeof planTaskSchema>;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: idSchema,
  kind: z.literal("plan"),
  replace: z.boolean(),
  tasks: z.array(planTaskSchema).max(PLAN_MAX_TASKS),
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
    typeof permissionEntrySchema,
    typeof planEntrySchema,
  ]
> = z.discriminatedUnion("kind", [
  messageEntrySchema,
  thinkingEntrySchema,
  toolCallEntrySchema,
  toolResultEntrySchema,
  noticeEntrySchema,
  commandEntrySchema,
  commandOutputEntrySchema,
  permissionEntrySchema,
  planEntrySchema,
]);
export type ConversationEntry = z.infer<typeof conversationEntrySchema>;
/** A question the agent asks with its question tool (decision 0119 §6). */
export type ConversationAsk = z.infer<typeof askSchema>;
