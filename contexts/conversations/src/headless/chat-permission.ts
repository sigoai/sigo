import type { ConversationEntry } from "../contract.ts";
import { toolRow } from "./chat-tools.ts";
import type { ChatTool } from "./chat-view-types.ts";

type Permission = Extract<ConversationEntry, { kind: "permission" }>;

/** A Chat bridge's waiting permission request, for the request card (decision 0106). */
export interface ChatPermission {
  /** The protocol's options in order; each key is typed into the terminal to answer. */
  readonly options: Permission["options"];
  /** The tool it asks about, opened to the change an edit would make. */
  readonly tool?: ChatTool | undefined;
}

/**
 * What the newest permission request offers, while the terminal's Inbox entry waits on it (`question` is the entry's
 * `status.msg`); undefined for any other request, or one this conversation has not caught up with yet.
 */
export function chatPermission(
  entries: readonly ConversationEntry[],
  question: string | null | undefined,
): ChatPermission | undefined {
  const asked = entries.findLast((entry): entry is Permission => entry.kind === "permission");
  if (!asked || asked.question !== question) return undefined;
  const call = entries.find(
    (entry) => entry.kind === "tool_call" && entry.toolUseId === asked.toolUseId,
  );
  if (call?.kind !== "tool_call") return { options: asked.options };
  // The change is shown as if made: the row's diff body, without a status (the card is the status) or a way to open
  // the file, which does not have the change yet.
  const change = asked.hunks && {
    id: `${asked.id}:change`,
    kind: "tool_result" as const,
    toolUseId: asked.toolUseId,
    status: "done" as const,
    text: "",
    lineCount: 0,
    hunks: asked.hunks,
    added: asked.added ?? 0,
    removed: asked.removed ?? 0,
  };
  const { status: _status, block, ...row } = toolRow(call, change, false);
  const body = block && (({ open: _open, ...rest }) => rest)(block);
  return {
    options: asked.options,
    tool: { ...row, ...(body && { block: body, defaultExpanded: true }) },
  };
}
