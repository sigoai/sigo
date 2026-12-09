import { z } from "zod";

import type { ConversationEntry } from "../contract/entry.ts";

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
  | { readonly kind: "entry"; readonly entry: ConversationEntry }
  | { readonly kind: "ignored" }
  | { readonly kind: "unknown" }
  | { readonly kind: "malformed" };

// Record types Claude writes that carry no user-visible message; ignoring them is not a drop.
const IGNORED_TYPES: ReadonlySet<string> = new Set([
  "attachment",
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

const blockSchema = z.looseObject({ type: z.string(), text: z.string().optional() });
const recordSchema = z.looseObject({
  type: z.string(),
  uuid: z.string().min(1).optional(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  timestamp: z.string().optional(),
  message: z
    .looseObject({ content: z.union([z.string(), z.array(blockSchema)]).optional() })
    .optional(),
});

function textOf(content: string | readonly z.infer<typeof blockSchema>[] | undefined): string {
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
  const { type, uuid, isSidechain, isMeta, isCompactSummary, timestamp, message } = record.data;
  if (IGNORED_TYPES.has(type)) return { kind: "ignored" };
  if (type !== "user" && type !== "assistant") return { kind: "unknown" };
  // Subagent chatter and injected meta prompts are not part of the visible conversation.
  if (isSidechain || isMeta || !uuid) return { kind: "ignored" };
  const text = textOf(message?.content);
  if (text === "") return { kind: "ignored" };
  // The auto-compaction summary is a user-role record Claude writes itself, never something the user said.
  const kind = isCompactSummary ? "compaction" : type;
  return { kind: "entry", entry: { id: uuid, kind, text, ...(timestamp && { at: timestamp }) } };
}

export function parseClaudeTranscript(source: string): ParsedTranscript {
  const entries: ConversationEntry[] = [];
  let unknown = 0;
  let malformed = 0;
  for (const line of source.split("\n")) {
    if (line.trim() === "") continue;
    const result = parseClaudeLine(line);
    if (result.kind === "entry") entries.push(result.entry);
    else if (result.kind === "unknown") unknown += 1;
    else if (result.kind === "malformed") malformed += 1;
  }
  return { entries, dropped: { unknown, malformed } };
}
