import { z } from "zod";

import type { ConversationEntry } from "../../../contract/entry.ts";
import { cut, keptHunks, shownPath, textChangeHunks } from "../kit.ts";

// ACP tool calls (`tool_call`, `tool_call_update`, and the call a permission request asks about) as Chat's tool call
// and result entries. A call's fields arrive spread over these messages, so the bridge merges them per call.

/** One ACP tool call's fields, any of which may be missing from a given message. */
export interface AcpToolCall {
  readonly toolCallId: string;
  readonly name?: string | undefined;
  readonly kind?: string | undefined;
  readonly title?: string | undefined;
  readonly status?: string | undefined;
  readonly locations?: readonly { readonly path: string }[] | undefined;
  readonly rawInput?: unknown;
  readonly content?:
    | readonly {
        readonly type: string;
        readonly path?: string | undefined;
        readonly oldText?: string | null | undefined;
        readonly newText?: string | undefined;
        readonly content?:
          | { readonly type: string; readonly text?: string | undefined }
          | undefined;
      }[]
    | undefined;
}

const acpToolCallSchema = z.looseObject({
  toolCallId: z.string().min(1).max(256),
  name: z.string().max(256).optional(),
  kind: z.string().max(64).optional(),
  title: z.string().max(4096).optional(),
  status: z.string().max(64).optional(),
  locations: z.array(z.looseObject({ path: z.string().max(4096) })).optional(),
  rawInput: z.unknown().optional(),
  content: z
    .array(
      z.looseObject({
        type: z.string(),
        path: z.string().max(4096).optional(),
        oldText: z.string().nullish(),
        newText: z.string().optional(),
        content: z.looseObject({ type: z.string(), text: z.string().optional() }).optional(),
      }),
    )
    .optional(),
});

/** An ACP tool call (or update to one) from the agent, or undefined when it is not one. */
export function parseToolCall(value: unknown): AcpToolCall | undefined {
  return acpToolCallSchema.safeParse(value).data;
}

type ToolCallEntry = Extract<ConversationEntry, { kind: "tool_call" }>;
type ToolResultEntry = Extract<ConversationEntry, { kind: "tool_result" }>;

/** Later fields win; the ones a message leaves out keep their earlier value. */
export function mergeToolCall(before: AcpToolCall | undefined, update: AcpToolCall): AcpToolCall {
  if (!before) return update;
  const defined = Object.fromEntries(
    Object.entries(update).filter(([, value]) => value !== undefined),
  );
  return { ...before, ...defined };
}

const EDIT_KINDS = new Set(["edit", "delete", "move"]);

/** The call as a Chat tool call entry: what it does, from ACP's `kind`, and what it acts on. */
export function toolCallFields(
  call: AcpToolCall,
  cwd: string,
): Omit<ToolCallEntry, "id" | "kind" | "at"> {
  const file = call.locations?.[0]?.path ?? call.content?.find((item) => item.path)?.path;
  const shown = file && shownPath(file, cwd);
  const name = call.name ?? call.kind ?? "tool";
  const title = call.title ?? name;
  const base = { toolUseId: call.toolCallId, name };
  if (call.kind && EDIT_KINDS.has(call.kind) && shown && file)
    return { ...base, tool: "edit", text: shown, file };
  if (call.kind === "read" && shown && file) return { ...base, tool: "file", text: shown, file };
  if (call.kind === "search") return { ...base, tool: "search", text: title };
  if (call.kind === "execute") {
    const command = z.looseObject({ command: z.string() }).safeParse(call.rawInput).data?.command;
    return { ...base, tool: "command", text: command ?? title };
  }
  return { ...base, tool: "other", text: title };
}

/** The change an edit call carries, as kept hunks with counts of the whole change; undefined when it carries none. */
export function toolCallChange(
  call: AcpToolCall,
): Pick<ToolResultEntry, "hunks" | "added" | "removed"> | undefined {
  const diffs = (call.content ?? []).filter(
    (item) => item.type === "diff" && item.newText !== undefined,
  );
  if (diffs.length === 0) return undefined;
  return keptHunks(diffs.flatMap((item) => textChangeHunks(item.oldText, item.newText ?? "")));
}

/** The finished call as a Chat tool result entry: its text output, and an edit's change once it is done. */
export function toolResultFields(
  call: AcpToolCall,
  status: "done" | "failed",
): Omit<ToolResultEntry, "id" | "kind" | "at"> {
  const output = (call.content ?? [])
    .map((item) => (item.type === "content" ? (item.content?.text ?? "") : ""))
    .filter((text) => text !== "")
    .join("\n");
  const { text, lineCount } = cut(output);
  const change = status === "done" ? toolCallChange(call) : undefined;
  return { toolUseId: call.toolCallId, status, text, lineCount, ...change };
}
