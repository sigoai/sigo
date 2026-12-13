import type { ConversationAsk, ConversationEntry } from "../contract.ts";
import { toolRow } from "./chat-tools.ts";
import type { ChatTool } from "./chat-view-types.ts";

/** A waiting permission request, for the request card (decisions 0106, 0131). */
export interface ChatPermission {
  /** As the adapter words it: the bridge's question, or one made from what a hook reported. */
  readonly question: string;
  /** The options in order, then what Esc answers; each key is typed into the terminal to answer. */
  readonly options: readonly ChatPromptOption[];
  /** The tool it asks about, opened to the change an edit would make. */
  readonly tool?: ChatTool | undefined;
}

/** How far a hook's permission report and core's blocked time may lie apart and still be the same request. */
const ASKED_NEAR_MS = 30_000;

/**
 * What the newest permission request offers, while the terminal's Inbox entry waits on it; undefined for any other
 * request, or one this conversation has not caught up with yet. A bridge reports its question as `status.msg`, so the
 * two match. An agent's hook cannot name it to core (Codex), so there nothing in the conversation may have happened
 * after it (an entry written late but dated before it does not count), and it must be asked within moments of core
 * seeing the agent blocked.
 */
export function chatPermission(
  entries: readonly ConversationEntry[],
  question: string | null | undefined,
  blockedAt?: number,
): ChatPermission | undefined {
  const index = entries.findLastIndex((entry) => entry.kind === "permission");
  const asked = entries[index];
  if (asked?.kind !== "permission") return undefined;
  const at = asked.at === undefined ? Number.NaN : Date.parse(asked.at);
  const hooked =
    blockedAt !== undefined &&
    Math.abs(at - blockedAt) <= ASKED_NEAR_MS &&
    entries.slice(index + 1).every((entry) => entry.at !== undefined && Date.parse(entry.at) <= at);
  if (asked.question !== question && !hooked) return undefined;
  const options = [
    ...asked.options,
    ...(asked.escape === undefined ? [] : [{ key: "esc", text: asked.escape }]),
  ];
  const call = entries.find(
    (entry) => entry.kind === "tool_call" && entry.toolUseId === asked.toolUseId,
  );
  if (call?.kind !== "tool_call") {
    if (asked.command === undefined) return { question: asked.question, options };
    // A hook names no call, only the command: every line of it, open, so nothing that would run is out of sight.
    const lines = asked.command.split("\n");
    const tool: ChatTool = {
      id: `${asked.id}:command`,
      kind: "command",
      label: lines[0] ?? "",
      block: {
        label: "Command",
        lines: lines.map((text, index) => ({
          parts: [{ text: index === 0 ? "$ " : "  ", tone: "comment" as const }, { text }],
        })),
      },
      defaultExpanded: true,
    };
    return { question: asked.question, options, tool };
  }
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
    question: asked.question,
    options,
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

/** One pick on the request card: `key` is what Quick reply sends to the terminal. */
export interface ChatPromptOption {
  readonly key: string;
  readonly text: string;
  readonly description?: string | undefined;
  /** `Other reply…`: opens the terminal, where the agent takes typed text, instead of sending `key`. */
  readonly opensTerminal?: boolean | undefined;
}

/**
 * The request card's content (decision 0131): one shape whichever agent asks. Each agent's adapter reports what it
 * knows as conversation entries (a bridge's or hook's `permission`, a question tool's `ask`); this is the only reading
 * of them, so clients draw the card without knowing the agent.
 */
export interface ChatPrompt {
  readonly question: string;
  readonly header?: string | undefined;
  /** Absent: the card offers bare keys on the terminal's last lines. */
  readonly options?: readonly ChatPromptOption[] | undefined;
  /** The tool a permission request asks about, opened to its change. */
  readonly tool?: ChatTool | undefined;
  /** The options are only in the terminal (several questions, or several answers). */
  readonly inTerminal?: true | undefined;
}

/**
 * What the card shows while the terminal's Inbox entry waits: a permission request the conversation knows of, else
 * the question tool's question, else the Inbox's own words with no options. `entries` is undefined while the
 * conversation is not open.
 */
export function chatPrompt(
  entries: readonly ConversationEntry[] | undefined,
  inbox: {
    readonly message?: string | null | undefined;
    readonly title: string;
    readonly blockedAt?: number | undefined;
  },
): ChatPrompt {
  const said = inbox.message ?? inbox.title;
  const permission = entries && chatPermission(entries, inbox.message, inbox.blockedAt);
  if (permission) return permission;
  const ask = entries && chatQuestion(entries);
  if (!ask) return { question: said };
  return {
    question: ask.question,
    ...(ask.header && { header: ask.header }),
    ...(ask.several ? { inTerminal: true as const } : { options: chatQuestionOptions(ask) }),
  };
}

/** A question's options as the request card's rows, keyed `1`-`n`, then `Other reply…`, which opens the terminal. */
export function chatQuestionOptions(ask: ConversationAsk): ChatPromptOption[] {
  return [
    ...ask.options.map((option, index) => ({
      key: String(index + 1),
      text: option.label,
      description: option.description,
    })),
    { key: String(ask.options.length + 1), text: "Other reply…", opensTerminal: true },
  ];
}
