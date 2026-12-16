import { z } from "zod";

import { NOTICE_RESULT_MAX_CHARS, type ConversationEntry } from "../../../contract/entry.ts";
import { STOPPED_NOTICE } from "../kit.ts";
import { apiErrorNotice, hookNotice, systemRecord } from "./claude-notices.ts";
import { CLAUDE_PLAN_TOOLS, claudePlanEntry, claudeTodoPlan } from "./claude-plan.ts";
import { toolCallEntry, toolResultEntry, withoutReminders } from "./claude-tools.ts";

export interface TranscriptDropCounts {
  /** Records of a type this adapter does not know. */
  readonly unknown: number;
  /** Lines that are not valid JSON objects. */
  readonly malformed: number;
}

export interface ParsedTranscript {
  readonly entries: readonly ConversationEntry[];
  readonly dropped: TranscriptDropCounts;
}

/** Characters of a subagent tool's summary line kept for its nested row. */
const NESTED_LINE_MAX_CHARS = 500;

export type ClaudeLineResult =
  | {
      readonly kind: "entries";
      readonly entries: readonly ConversationEntry[];
      /**
       * On a message the user typed: the record it follows (`parentUuid`). A later message that follows the same
       * record means Claude Code went back to it (a stop before the answer, or its rewind) and dropped this one.
       */
      readonly branch?: string | undefined;
    }
  | {
      readonly kind: "ignored";
      /** A compaction's boundary: the context size before it, for the summary record that follows. */
      readonly compacted?: number | undefined;
    }
  | { readonly kind: "unknown" }
  | { readonly kind: "malformed" };

// Record types Claude writes that carry no user-visible message; ignoring them is not a drop. Attachments and system
// records are read for the few that do (see `queuedEntry` and `systemRecord`).
const IGNORED_TYPES: ReadonlySet<string> = new Set([
  "mode",
  "permission-mode",
  "last-prompt",
  "session-owner",
  "atis-latch",
  "api-request",
  "api-request-route",
  "api-request-blob",
  "api-request-shape",
  "ai-title",
  "queue-operation",
  "file-history-snapshot",
  "file-history-delta",
  "tools-used",
  "summary",
]);

const textBlockSchema = z.looseObject({ type: z.string(), text: z.string().optional() });
const blockSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  // tool_use
  id: z.string().min(1).max(256).optional(),
  name: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  // tool_result
  tool_use_id: z.string().min(1).max(256).optional(),
  content: z.union([z.string(), z.array(textBlockSchema)]).optional(),
  is_error: z.boolean().optional(),
});
type Block = z.infer<typeof blockSchema>;
const recordSchema = z.looseObject({
  type: z.string(),
  uuid: z.string().min(1).optional(),
  parentUuid: z.string().min(1).nullish(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  isApiErrorMessage: z.boolean().optional(),
  timestamp: z.string().optional(),
  cwd: z.string().optional(),
  message: z
    .looseObject({
      id: z.string().min(1).max(256).optional(),
      content: z.union([z.string(), z.array(blockSchema)]).optional(),
      usage: z.looseObject({ output_tokens: z.number().int().nonnegative().optional() }).optional(),
    })
    .optional(),
  toolUseResult: z.unknown().optional(),
  attachment: z.unknown().optional(),
});
/** What Claude Code delivers to the agent while it works: a message the user sent mid-turn, or a task notification. */
const queuedCommandSchema = z.looseObject({
  type: z.literal("queued_command"),
  prompt: z.union([z.string(), z.array(textBlockSchema)]),
  origin: z.looseObject({ kind: z.string() }).optional(),
});

function textOf(content: string | readonly z.infer<typeof textBlockSchema>[] | undefined): string {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  return content
    .filter((block) => block.type === "text" && block.text)
    .map((block) => block.text)
    .join("\n\n");
}

/**
 * A parser for one transcript, read in order: it carries the context size a compaction's boundary records to the
 * summary record after it (decision 0150).
 */
export function claudeLineParser(): (line: string) => ClaudeLineResult {
  let compacted: number | undefined;
  return (line) => {
    const result = parseClaudeLine(line, compacted === undefined ? {} : { compacted });
    if (result.kind === "ignored" && result.compacted !== undefined) compacted = result.compacted;
    else if (result.kind === "entries" && result.entries.some(({ kind }) => kind === "compaction"))
      compacted = undefined;
    return result;
  };
}

/**
 * Maps one transcript line. With `parent`, the line comes from the file of a subagent that call started (decision
 * 0089): only its tool calls and results show, nested under that call, each result cut to its summary line.
 * `compacted` is the context size the last compaction boundary recorded, for its summary (see `claudeLineParser`).
 */
export function parseClaudeLine(
  line: string,
  { parent, compacted }: { readonly parent?: string; readonly compacted?: number } = {},
): ClaudeLineResult {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return { kind: "malformed" };
  }
  const record = recordSchema.safeParse(json);
  if (!record.success) return { kind: "malformed" };
  const {
    type,
    uuid,
    parentUuid,
    isSidechain,
    isMeta,
    isCompactSummary,
    isApiErrorMessage,
    timestamp,
    cwd,
    message,
    toolUseResult,
    attachment,
  } = record.data;
  if (type === "attachment") {
    return parent
      ? { kind: "ignored" }
      : queuedEntry(attachment, { uuid, isSidechain, at: timestamp });
  }
  if (type === "system") {
    if (parent || isSidechain || !uuid) return { kind: "ignored" };
    const { notice, compacted: tokens } = systemRecord(json, uuid, timestamp);
    return notice ? { kind: "entries", entries: [notice] } : { kind: "ignored", compacted: tokens };
  }
  if (IGNORED_TYPES.has(type)) return { kind: "ignored" };
  if (type !== "user" && type !== "assistant") return { kind: "unknown" };
  // Subagent chatter and injected meta prompts are not part of the visible conversation.
  if ((isSidechain && !parent) || isMeta || !uuid) return { kind: "ignored" };
  // An API error Claude Code wrote as the agent's reply is an error row, not the agent's words.
  if (type === "assistant" && isApiErrorMessage) {
    if (parent) return { kind: "ignored" };
    const notice = apiErrorNotice(uuid, textOf(message?.content), timestamp);
    return { kind: "entries", entries: [notice] };
  }
  const content = message?.content;
  const blocks: readonly Block[] =
    typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
  // The auto-compaction summary is a user-role record Claude writes itself, never something the user said.
  const textKind = isCompactSummary ? "compaction" : type;
  const entries: ConversationEntry[] = [];
  // One record is one entry almost always; any further block gets its index appended to stay unique and stable.
  const nextId = (index: number) => (entries.length === 0 ? uuid : `${uuid}:${index}`);
  const at = timestamp;
  let text: string[] = [];
  let textIndex = 0;
  const flushText = () => {
    const joined = text.join("\n\n");
    const injected = textKind === "user" ? injectedText(joined) : undefined;
    if (injected) entries.push({ id: nextId(textIndex), ...injected, ...(at && { at }) });
    else if (joined !== "") {
      const tokens = textKind === "compaction" ? compacted : undefined;
      entries.push({
        id: nextId(textIndex),
        kind: textKind,
        text: joined,
        ...(tokens !== undefined && { tokens }),
        ...(at && { at }),
      });
    }
    text = [];
  };
  blocks.forEach((block, index) => {
    if (block.type === "text") {
      if (text.length === 0) textIndex = index;
      if (block.text) text.push(block.text);
      return;
    }
    flushText();
    const entry = blockEntry(nextId(index), block, type, { toolUseResult, at, cwd });
    if (entry) entries.push(entry);
  });
  flushText();
  // Claude splits one model message into several records that all repeat its usage; the message id lets totals
  // count it once.
  const output = message?.usage?.output_tokens;
  if (type === "assistant" && message?.id && output !== undefined) {
    const usage = { message: message.id, output };
    for (const entry of entries) {
      if (entry.kind === "assistant" || entry.kind === "thinking" || entry.kind === "tool_call")
        entry.usage = usage;
    }
  }
  const shown = parent ? entries.flatMap((entry) => nestedEntry(entry, parent)) : entries;
  if (shown.length === 0) return { kind: "ignored" };
  const typed = !parent && parentUuid && shown[0]?.kind === "user";
  return { kind: "entries", entries: shown, ...(typed && { branch: parentUuid }) };
}

/**
 * A subagent's tool call or result as a nested row needs it: tagged with the call that started the subagent, without
 * usage (the subagent's tokens are not the turn's), and a result cut to the line its summary shows (the failure
 * reason, or the last line of output) with the counts kept.
 */
function nestedEntry(entry: ConversationEntry, parent: string): ConversationEntry[] {
  if (entry.kind === "tool_call") {
    const { usage: _usage, ...call } = entry;
    return [{ ...call, parent }];
  }
  if (entry.kind !== "tool_result") return [];
  const { hunks: _hunks, ...result } = entry;
  const lines = result.text.split("\n").filter((line) => line.trim() !== "");
  const line = (result.status === "failed" ? lines[0] : lines.at(-1)) ?? "";
  return [{ ...result, text: line.trim().slice(0, NESTED_LINE_MAX_CHARS), parent }];
}

/**
 * A message the user sent while the agent worked reads as theirs; a task notification delivered mid-turn, or a hook's
 * result, reads as a notice in that turn. Other attachments (context, messages from other agents) are not shown.
 */
function queuedEntry(
  attachment: unknown,
  {
    uuid,
    isSidechain,
    at,
  }: { uuid: string | undefined; isSidechain: boolean | undefined; at: string | undefined },
): ClaudeLineResult {
  if (isSidechain || !uuid) return { kind: "ignored" };
  const hook = hookNotice(attachment, uuid, at);
  if (hook) return { kind: "entries", entries: [hook] };
  const queued = queuedCommandSchema.safeParse(attachment);
  if (!queued.success) return { kind: "ignored" };
  const text = textOf(queued.data.prompt);
  const notice = taskNotice(text);
  if (notice) {
    return {
      kind: "entries",
      entries: [{ id: uuid, kind: "notice", ...notice, midTurn: true, ...(at && { at }) }],
    };
  }
  if (queued.data.origin?.kind !== "human" || text === "") return { kind: "ignored" };
  return { kind: "entries", entries: [{ id: uuid, kind: "user", text, ...(at && { at }) }] };
}

/** The trimmed text of the first `<name>` element in text Claude Code marked up; undefined when it has none. */
function tagText(text: string, name: string): string | undefined {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();
}

/**
 * User-role text Claude Code writes on the user's behalf rather than as a message: a background task's notification,
 * a slash or `!` command and what it printed, or the mark it leaves when the user interrupts the agent. Undefined for
 * anything the user typed as a message.
 */
function injectedText(
  text: string,
):
  | ({ kind: "notice" } & NonNullable<ReturnType<typeof taskNotice>>)
  | { kind: "command" | "command_output"; text: string }
  | undefined {
  const notice = taskNotice(text);
  if (notice) return { kind: "notice", ...notice };
  const trimmed = text.trim();
  if (/^\[Request interrupted by user[^\]]*\]$/.test(trimmed)) return STOPPED_NOTICE;
  if (/^<command-(name|message|args)>/.test(trimmed)) {
    const name = tagText(trimmed, "command-name") ?? "";
    const command = [name.startsWith("/") ? name : `/${name}`, tagText(trimmed, "command-args")];
    return { kind: "command", text: command.filter(Boolean).join(" ") };
  }
  if (trimmed.startsWith("<bash-input>")) {
    return { kind: "command", text: `!${tagText(trimmed, "bash-input") ?? ""}` };
  }
  if (/^<(local-command-stdout|bash-stdout|bash-stderr)>/.test(trimmed)) {
    const output =
      tagText(trimmed, "local-command-stdout") ||
      tagText(trimmed, "bash-stdout") ||
      tagText(trimmed, "bash-stderr") ||
      "";
    return { kind: "command_output", text: output };
  }
  return undefined;
}

/**
 * Claude Code tells the agent a background task finished by writing a user-role `<task-notification>` record; it is
 * not something the user said, so it reads as a notice with the task's summary.
 */
function taskNotice(text: string):
  | {
      text: string;
      tone: "done" | "failed" | "stopped";
      toolUseId?: string;
      result?: string;
      toolCount?: number;
      durationMs?: number;
    }
  | undefined {
  if (!/^\s*<task-notification>/.test(text)) return undefined;
  const tag = (name: string) => tagText(text, name);
  const status = tag("status");
  // A monitor's event reports what it saw, not its end, so it finishes no call; the event shows as its preview.
  const event = status === undefined ? tag("event") : undefined;
  const toolUseId = event === undefined ? tag("tool-use-id") : undefined;
  const result = tag("result") ?? event;
  // A subagent's finish says how many tools it used and how long it ran (Claude Code 2.1.340).
  const count = (name: string) => {
    const value = tag(name);
    return value && /^\d{1,12}$/.test(value) ? Number(value) : undefined;
  };
  const toolCount = count("tool_uses");
  const durationMs = count("duration_ms");
  return {
    text: tag("summary") || "Background task finished",
    tone: status === "completed" ? "done" : status === "failed" ? "failed" : "stopped",
    ...(toolUseId && toolUseId.length <= 256 && { toolUseId }),
    ...(result && { result: result.slice(0, NOTICE_RESULT_MAX_CHARS) }),
    ...(toolCount !== undefined && { toolCount }),
    ...(durationMs !== undefined && { durationMs }),
  };
}

function blockEntry(
  id: string,
  block: Block,
  role: "user" | "assistant",
  {
    toolUseResult,
    at,
    cwd,
  }: { toolUseResult: unknown; at: string | undefined; cwd: string | undefined },
): ConversationEntry | undefined {
  if (role === "assistant" && block.type === "thinking") {
    return { id, kind: "thinking", text: block.thinking ?? "", ...(at && { at }) };
  }
  if (role === "assistant" && block.type === "tool_use" && block.id && block.name) {
    // The plan shows on the task board, not as tool rows (decision 0117).
    if (block.name === "TodoWrite") return claudeTodoPlan(id, block.input ?? {}, at);
    if (CLAUDE_PLAN_TOOLS.has(block.name)) return undefined;
    return toolCallEntry(
      id,
      { id: block.id, name: block.name, input: block.input ?? {} },
      { at, cwd },
    );
  }
  if (role === "user" && block.type === "tool_result" && block.tool_use_id) {
    const content = withoutReminders(textOf(block.content));
    const plan = claudePlanEntry(id, content, toolUseResult, at);
    if (plan) return plan;
    return toolResultEntry(
      id,
      { toolUseId: block.tool_use_id, content, isError: block.is_error === true },
      toolUseResult,
      at,
    );
  }
  // Images and block types Sigo does not draw yet.
  return undefined;
}

export function parseClaudeTranscript(source: string): ParsedTranscript {
  const entries: ConversationEntry[] = [];
  let unknown = 0;
  let malformed = 0;
  const parse = claudeLineParser();
  for (const line of source.split("\n")) {
    if (line.trim() === "") continue;
    const result = parse(line);
    if (result.kind === "entries") entries.push(...result.entries);
    else if (result.kind === "unknown") unknown += 1;
    else if (result.kind === "malformed") malformed += 1;
  }
  return { entries, dropped: { unknown, malformed } };
}
