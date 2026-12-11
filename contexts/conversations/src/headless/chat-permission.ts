import type { ConversationAsk, ConversationEntry } from "../contract.ts";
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

/**
 * The question Claude Code's question tool waits on (decision 0119 §6): its newest call that has no result yet.
 * Undefined once it is answered, or when the conversation has not caught up with it.
 */
export function chatQuestion(entries: readonly ConversationEntry[]): ConversationAsk | undefined {
  const asked = entries.findLast((entry) => entry.kind === "tool_call" && entry.ask !== undefined);
  if (asked?.kind !== "tool_call" || !asked.ask) return undefined;
  const answered = entries.some(
    (entry) => entry.kind === "tool_result" && entry.toolUseId === asked.toolUseId,
  );
  return answered ? undefined : asked.ask;
}

/** A question's options as the request card's rows, keyed `1`-`n`, then `Other reply…`, which opens the terminal. */
export function chatQuestionOptions(ask: ConversationAsk): {
  key: string;
  text: string;
  description?: string | undefined;
  opensTerminal?: boolean | undefined;
}[] {
  return [
    ...ask.options.map((option, index) => ({
      key: String(index + 1),
      text: option.label,
      description: option.description,
    })),
    { key: String(ask.options.length + 1), text: "Other reply…", opensTerminal: true },
  ];
}
