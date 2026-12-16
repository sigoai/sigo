import { z } from "zod";

import type { ConversationAsk, ConversationEntry } from "../../../contract/entry.ts";
import type { TranscriptLineResult } from "../../transcript-tail.ts";
import {
  cut,
  errorNotice,
  firstString,
  inputLines,
  keptHunks,
  mcpToolName,
  shownPath,
  STOPPED_NOTICE,
  TOOL_OUTPUT_MAX_CHARS,
  versionWithin,
} from "../kit.ts";
import { codexQuestionRecord } from "./codex-questions.ts";

// Codex writes each conversation to `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` (ADR-0012); since 0.174
// the history is paginated: every line carries an `ordinal`, and a fork starts where its parent's lines end instead
// of copying them (`history_base`). Chat reads the items Codex reports complete (`event_msg` `item_completed`), the
// same items its own UI draws; the model-level `response_item` records repeat them with injected context.

/**
 * Codex versions whose rollouts this adapter reads: from the first verified (0.174, paginated history) up to 1.0,
 * where formats may change; a newer minor that changes shapes trips the parse-failure check instead.
 */
export const CODEX_VERSIONS = { from: [0, 174, 0], below: [1, 0, 0] } as const;

export function supportedCodexVersion(version: string): boolean {
  return versionWithin(version, CODEX_VERSIONS);
}

type ToolResultEntry = Extract<ConversationEntry, { kind: "tool_result" }>;

const idSchema = z.string().min(1).max(256);
const recordSchema = z.looseObject({
  timestamp: z.string().max(64).optional(),
  type: z.string(),
  payload: z.unknown(),
});
const textPartSchema = z.looseObject({ type: z.string(), text: z.string().optional() });

const sessionMetaSchema = z.looseObject({
  id: idSchema,
  cwd: z.string().max(4096).optional(),
  cli_version: z.string().max(64).optional(),
  history_base: z
    .looseObject({ thread_id: idSchema, end_byte_offset: z.number().int().nonnegative() })
    .nullish(),
});

const itemSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("UserMessage"), id: idSchema, content: z.array(textPartSchema) }),
  z.looseObject({
    type: z.literal("AgentMessage"),
    id: idSchema,
    content: z.array(textPartSchema),
    // `request_user_input_async` (0.177): the message is the question, recorded when asked, and its text repeats them.
    questions: z
      .array(z.looseObject({ title: z.string(), options: z.array(z.string()).nullish() }))
      .nullish(),
  }),
  z.looseObject({ type: z.literal("Reasoning"), id: idSchema, summary_text: z.array(z.string()) }),
  z.looseObject({
    type: z.literal("CommandExecution"),
    id: idSchema,
    command: z.array(z.string()),
    status: z.string(),
    aggregated_output: z.string().nullish(),
    exit_code: z.number().int().nullish(),
  }),
  z.looseObject({
    type: z.literal("FileChange"),
    id: idSchema,
    status: z.string(),
    changes: z.record(
      z.string(),
      z.looseObject({
        type: z.string(),
        unified_diff: z.string().optional(),
        content: z.string().optional(),
        move_path: z.string().nullish(),
      }),
    ),
  }),
  z.looseObject({
    type: z.literal("McpToolCall"),
    id: idSchema,
    server: z.string(),
    tool: z.string(),
    arguments: z.record(z.string(), z.unknown()).nullish(),
    status: z.string(),
    result: z.looseObject({ content: z.array(textPartSchema).optional() }).nullish(),
  }),
  z.looseObject({
    type: z.literal("Extension"),
    id: idSchema,
    kind: z.string(),
    query: z.string().nullish(),
    results: z.array(z.looseObject({ title: z.string().optional() })).optional(),
  }),
  z.looseObject({ type: z.literal("ContextCompaction"), id: idSchema }),
]);
type Item = z.infer<typeof itemSchema>;
const MAPPED_ITEMS: ReadonlySet<string> = new Set(
  itemSchema.options.map((option) => option.shape.type.value),
);
/** Items Chat does not draw yet: image views and Codex's own subagents (spawn_agent and friends, decision 0089). */
const IGNORED_ITEMS: ReadonlySet<string> = new Set([
  "ImageView",
  "SubAgentActivity",
  "CollabAgentToolCall",
]);
/** Record types that carry nothing Chat draws, or repeat what an `item_completed` already says. */
const IGNORED_RECORDS: ReadonlySet<string> = new Set([
  "session_meta",
  "turn_context",
  "compacted",
  "token_usage_record",
  "world_state",
  "inter_agent_communication_metadata",
]);

const STATUSES: Readonly<Record<string, ToolResultEntry["status"]>> = {
  completed: "done",
  failed: "failed",
  declined: "failed",
};

/** What a rollout's first line says about it: its conversation, Codex version, and where a fork's history starts. */
export interface CodexSessionMeta {
  readonly id: string;
  readonly cwd: string | undefined;
  readonly version: string | undefined;
  /** A fork's earlier history: the first `endByteOffset` bytes of conversation `threadId`'s rollout. */
  readonly base: { readonly threadId: string; readonly endByteOffset: number } | undefined;
}

export function codexSessionMeta(line: string): CodexSessionMeta | undefined {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return undefined;
  }
  const record = recordSchema.safeParse(json);
  if (!record.success || record.data.type !== "session_meta") return undefined;
  const meta = sessionMetaSchema.safeParse(record.data.payload);
  if (!meta.success) return undefined;
  const { id, cwd, cli_version, history_base } = meta.data;
  return {
    id,
    cwd,
    version: cli_version,
    base: history_base
      ? { threadId: history_base.thread_id, endByteOffset: history_base.end_byte_offset }
      : undefined,
  };
}

/** A parser for one rollout, read in order: it keeps the conversation's folder to show paths relative to it. */
export function codexLineParser(): (line: string) => TranscriptLineResult {
  let cwd: string | undefined;
  // Plan-mode question calls still waiting on their output, which answers them.
  const asking = new Set<string>();
  return (line) => {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return { kind: "malformed" };
    }
    const record = recordSchema.safeParse(json);
    if (!record.success) return { kind: "malformed" };
    const { type, payload, timestamp } = record.data;
    if (type === "session_meta") cwd = codexSessionMeta(line)?.cwd ?? cwd;
    if (type === "response_item") return codexQuestionRecord(payload, timestamp, asking);
    if (IGNORED_RECORDS.has(type)) return { kind: "ignored" };
    if (type !== "event_msg") return { kind: "unknown" };
    // Only `item_completed` carries an item; token counts and turn events have none and are not malformed.
    const event = z
      .looseObject({ type: z.string(), item: z.unknown().optional() })
      .safeParse(payload);
    if (!event.success) return { kind: "malformed" };
    if (event.data.type === "turn_aborted") return stoppedTurn(payload, timestamp);
    if (event.data.type === "task_complete") return failedTurn(payload, timestamp);
    if (event.data.type !== "item_completed") return { kind: "ignored" };
    const itemType = z.looseObject({ type: z.string() }).safeParse(event.data.item);
    if (!itemType.success) return { kind: "malformed" };
    if (IGNORED_ITEMS.has(itemType.data.type)) return { kind: "ignored" };
    if (!MAPPED_ITEMS.has(itemType.data.type)) return { kind: "unknown" };
    const item = itemSchema.safeParse(event.data.item);
    if (!item.success) return { kind: "malformed" };
    const entries = itemEntries(item.data, { at: timestamp, cwd });
    return entries.length > 0 ? { kind: "entries", entries } : { kind: "ignored" };
  };
}

const turnAbortedSchema = z.looseObject({ turn_id: idSchema, reason: z.string().max(64) });

/** A turn the user stopped (Esc in the TUI, or Stop in Chat); Codex records no partial reply for it, only this. */
function stoppedTurn(payload: unknown, at: string | undefined): TranscriptLineResult {
  const aborted = turnAbortedSchema.safeParse(payload);
  if (!aborted.success) return { kind: "malformed" };
  if (aborted.data.reason !== "interrupted") return { kind: "ignored" };
  const notice = { id: `${aborted.data.turn_id}:stopped`, ...STOPPED_NOTICE, ...(at && { at }) };
  return { kind: "entries", entries: [notice] };
}

/** A turn's end; one that failed (its request was refused, or the model is not offered) says why in `error`. */
const taskCompleteSchema = z.looseObject({
  turn_id: idSchema,
  error: z.looseObject({ message: z.string() }).nullish(),
});

/** A turn that ended in an error: Codex records it only on the turn's end, with no reply, so it shows as an error row. */
function failedTurn(payload: unknown, at: string | undefined): TranscriptLineResult {
  const complete = taskCompleteSchema.safeParse(payload);
  if (!complete.success) return { kind: "malformed" };
  const { turn_id: turn, error } = complete.data;
  if (!error) return { kind: "ignored" };
  return {
    kind: "entries",
    entries: [errorNotice(`${turn}:error`, { detail: error.message, at })],
  };
}

const joinText = (parts: readonly { type: string; text?: string | undefined }[], type: string) =>
  parts.flatMap((part) => (part.type === type && part.text ? [part.text] : [])).join("\n\n");

function itemEntries(
  item: Item,
  { at, cwd }: { at: string | undefined; cwd: string | undefined },
): ConversationEntry[] {
  const stamp = at ? { at } : {};
  const call = (toolUseId: string, fields: Omit<ToolCallFields, "toolUseId">) =>
    ({ id: toolUseId, kind: "tool_call", toolUseId, ...fields, ...stamp }) as const;
  const result = (toolUseId: string, status: string, fields: ResultFields) =>
    ({
      id: `${toolUseId}:result`,
      kind: "tool_result",
      toolUseId,
      status: STATUSES[status] ?? "interrupted",
      ...fields,
      ...stamp,
    }) as const;
  const shown = (path: string) => shownPath(path, cwd);

  switch (item.type) {
    case "UserMessage": {
      const text = joinText(item.content, "text");
      // An answer picked in Codex's question panel reads as what was picked, not its envelope.
      return text
        ? [{ id: item.id, kind: "user", text: questionReply(text) ?? text, ...stamp }]
        : [];
    }
    case "AgentMessage": {
      const text = joinText(item.content, "Text");
      const ask = askOf(item.questions);
      return text ? [{ id: item.id, kind: "assistant", text, ...(ask && { ask }), ...stamp }] : [];
    }
    case "Reasoning":
      // Codex keeps most reasoning private (no summary); only a summary is worth a row.
      return item.summary_text.length > 0
        ? [{ id: item.id, kind: "thinking", text: item.summary_text.join("\n\n"), ...stamp }]
        : [];
    case "CommandExecution": {
      // Codex runs every command as `<shell> -lc <script>`; the script is what the agent wrote.
      const [, flag = "", script] = item.command;
      const text =
        item.command.length === 3 && /^-l?c$/.test(flag) ? (script ?? "") : item.command.join(" ");
      return [
        call(item.id, {
          tool: "command",
          name: "exec",
          text: text.slice(0, TOOL_OUTPUT_MAX_CHARS),
        }),
        result(item.id, item.status, {
          ...cut(item.aggregated_output ?? ""),
          ...(typeof item.exit_code === "number" && { exitCode: item.exit_code }),
        }),
      ];
    }
    case "FileChange":
      // One patch can touch several files; each is its own row, as Claude's edits are.
      return Object.entries(item.changes).flatMap(([path, change], index) => {
        const toolUseId = `${item.id}:${index}`;
        const target = change.move_path ?? path;
        return [
          call(toolUseId, {
            tool: "edit",
            name: "apply_patch",
            text: change.move_path ? `${shown(path)} → ${shown(change.move_path)}` : shown(path),
            ...(target.startsWith("/") && target.length <= 4096 && { file: target }),
          }),
          result(toolUseId, item.status, {
            text: "",
            lineCount: 0,
            ...keptHunks(changeHunks(change)),
          }),
        ];
      });
    case "McpToolCall": {
      const input = item.arguments ?? {};
      const subject = firstString(input);
      const output = joinText(item.result?.content ?? [], "text");
      return [
        call(item.id, {
          tool: "other",
          name: mcpToolName(item.server, item.tool),
          text: typeof subject === "string" ? subject.slice(0, TOOL_OUTPUT_MAX_CHARS) : "",
          input: inputLines(input),
        }),
        result(item.id, item.status, cut(output)),
      ];
    }
    case "Extension": {
      if (item.kind !== "web.search") return [];
      const titles = (item.results ?? []).flatMap((found) => (found.title ? [found.title] : []));
      return [
        call(item.id, {
          tool: "search",
          name: "WebSearch",
          text: (item.query ?? "").slice(0, 4096),
        }),
        result(item.id, "completed", cut(titles.join("\n"))),
      ];
    }
    case "ContextCompaction":
      return [{ id: item.id, kind: "compaction", text: "", ...stamp }];
  }
}

/**
 * The first of Codex's async questions, for the request card (decision 0131). Its options wait in a panel Shift+Left
 * opens (`⇧← to answer`), where digits pick by position, so each is answered with Shift+Left, then its number. Codex
 * numbers its own `Other` row after them, which the card's `Other reply…` matches. Several questions, or more options
 * than digits, stay in the terminal.
 */
function askOf(
  questions: Extract<Item, { type: "AgentMessage" }>["questions"],
): ConversationAsk | undefined {
  const first = questions?.[0];
  if (!first?.title.trim()) return undefined;
  const options = (first.options ?? []).slice(0, 16);
  const several = (questions?.length ?? 0) > 1 || options.length > 9;
  return {
    question: first.title.slice(0, 4096),
    options: options.map((label, index) =>
      several
        ? { label: label.slice(0, 512) }
        : { label: label.slice(0, 512), keys: ["shift+left", String(index + 1)] },
    ),
    ...(several && { several: true as const }),
  };
}

/**
 * The answers in Codex's reply to its async questions (`<send_user_message_question_reply>` around a JSON list of
 * `{answer, question, questionItemId}`), one per line; undefined for any other message.
 */
function questionReply(text: string): string | undefined {
  const body =
    /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/.exec(
      text.trim(),
    )?.[1];
  if (body === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  const replies = z
    .array(z.looseObject({ answer: z.string() }))
    .min(1)
    .safeParse(json);
  return replies.success ? replies.data.map((reply) => reply.answer).join("\n") : undefined;
}

type ToolCallFields = Omit<Extract<ConversationEntry, { kind: "tool_call" }>, "id" | "kind" | "at">;
type ResultFields = Omit<ToolResultEntry, "id" | "kind" | "toolUseId" | "status" | "at">;

/** A change's hunks: Codex's unified diff for an update, the whole file as added (or removed) lines otherwise. */
function changeHunks(change: {
  readonly type: string;
  readonly unified_diff?: string | undefined;
  readonly content?: string | undefined;
}): { oldStart: number; newStart: number; lines: string[] }[] {
  if (change.unified_diff !== undefined) {
    const hunks: { oldStart: number; newStart: number; lines: string[] }[] = [];
    for (const line of change.unified_diff.replace(/\n$/, "").split("\n")) {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (header)
        hunks.push({ oldStart: Number(header[1]), newStart: Number(header[2]), lines: [] });
      else if (/^[ +-]/.test(line)) hunks.at(-1)?.lines.push(line);
    }
    return hunks;
  }
  if (change.content === undefined || change.content === "") return [];
  const lines = change.content.replace(/\n$/, "").split("\n");
  return change.type === "delete"
    ? [{ oldStart: 1, newStart: 0, lines: lines.map((line) => `-${line}`) }]
    : [{ oldStart: 0, newStart: 1, lines: lines.map((line) => `+${line}`) }];
}
