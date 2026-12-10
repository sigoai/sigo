import { z } from "zod";

import type { ConversationEntry } from "../contract/entry.ts";
import { toolCallEntry, toolResultEntry } from "./claude-tools.ts";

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

export type ClaudeLineResult =
  | { readonly kind: "entries"; readonly entries: readonly ConversationEntry[] }
  | { readonly kind: "ignored" }
  | { readonly kind: "unknown" }
  | { readonly kind: "malformed" };

// Record types Claude writes that carry no user-visible message; ignoring them is not a drop. Attachments are read
// for the few that do (see `queuedEntry`).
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
  "system",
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
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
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

export function parseClaudeLine(line: string): ClaudeLineResult {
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
    isSidechain,
    isMeta,
    isCompactSummary,
    timestamp,
    cwd,
    message,
    toolUseResult,
    attachment,
  } = record.data;
  if (type === "attachment") return queuedEntry(attachment, { uuid, isSidechain, at: timestamp });
  if (IGNORED_TYPES.has(type)) return { kind: "ignored" };
  if (type !== "user" && type !== "assistant") return { kind: "unknown" };
  // Subagent chatter and injected meta prompts are not part of the visible conversation.
  if (isSidechain || isMeta || !uuid) return { kind: "ignored" };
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
      entries.push({ id: nextId(textIndex), kind: textKind, text: joined, ...(at && { at }) });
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
  return entries.length > 0 ? { kind: "entries", entries } : { kind: "ignored" };
}

/**
 * A message the user sent while the agent worked reads as theirs; a task notification delivered mid-turn reads as a
 * notice in that turn. Other attachments (hooks, context, messages from other agents) are not shown.
 */
function queuedEntry(
  attachment: unknown,
  {
    uuid,
    isSidechain,
    at,
  }: { uuid: string | undefined; isSidechain: boolean | undefined; at: string | undefined },
): ClaudeLineResult {
  const queued = queuedCommandSchema.safeParse(attachment);
  if (!queued.success || isSidechain || !uuid) return { kind: "ignored" };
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
  | { kind: "notice"; text: string; tone: "done" | "failed" | "stopped" }
  | { kind: "command" | "command_output"; text: string }
  | undefined {
  const notice = taskNotice(text);
  if (notice) return { kind: "notice", ...notice };
  const trimmed = text.trim();
  if (/^\[Request interrupted by user[^\]]*\]$/.test(trimmed)) {
    return { kind: "notice", text: "Interrupted", tone: "stopped" };
  }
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
function taskNotice(
  text: string,
): { text: string; tone: "done" | "failed" | "stopped" } | undefined {
  if (!/^\s*<task-notification>/.test(text)) return undefined;
  const tag = (name: string) => tagText(text, name);
  const status = tag("status");
  return {
    text: tag("summary") || "Background task finished",
    tone: status === "completed" ? "done" : status === "failed" ? "failed" : "stopped",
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
    return toolCallEntry(
      id,
      { id: block.id, name: block.name, input: block.input ?? {} },
      { at, cwd },
    );
  }
  if (role === "user" && block.type === "tool_result" && block.tool_use_id) {
    const content = textOf(block.content);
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
  for (const line of source.split("\n")) {
    if (line.trim() === "") continue;
    const result = parseClaudeLine(line);
    if (result.kind === "entries") entries.push(...result.entries);
    else if (result.kind === "unknown") unknown += 1;
    else if (result.kind === "malformed") malformed += 1;
  }
  return { entries, dropped: { unknown, malformed } };
}
