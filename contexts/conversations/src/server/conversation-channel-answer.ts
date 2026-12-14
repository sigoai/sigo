import type { TerminalReference } from "@sigo/terminals/contract";

import type {
  AnswerKey,
  ConversationAnswerFailure,
  ConversationEntry,
  ConversationsResponse,
} from "../contract.ts";
import type { ConversationChannelSessionOptions } from "./conversation-channel-session-types.ts";

/** A question the agent asked in a message without stopping for it: the message, and when it was asked (ms). */
export interface AskedQuestion {
  readonly entry: string;
  readonly at: number;
}

/**
 * The question still open after `entries` (decision 0131): the newest message that asks one, until the user writes or
 * the agent moves to another conversation. The same rule as the clients' `chatAsked`.
 */
export function openQuestion(
  open: AskedQuestion | undefined,
  entries: readonly ConversationEntry[],
): AskedQuestion | undefined {
  let asked = open;
  for (const entry of entries)
    if (entry.kind === "assistant" && entry.ask)
      asked = { entry: entry.id, at: entry.at === undefined ? Number.NaN : Date.parse(entry.at) };
    else if (entry.kind === "user" || entry.kind === "new_conversation") asked = undefined;
  return asked;
}

/**
 * Answers the question of message `entry` with `keys` (the `answer` request). Codex never reports it to Inbox, so the
 * check is the conversation's: before each key it must still be the open question, with the agent still working on
 * the turn that asked it (Codex drops it when the turn ends); and nobody may have typed into the terminal through Sigo
 * since it was asked, which an earlier answer did even when the conversation does not show it yet.
 */
export async function answerQuestion(
  request: {
    readonly id: number;
    readonly seq: number;
    readonly entry: string;
    readonly keys: readonly AnswerKey[];
  },
  deps: {
    readonly reference: TerminalReference | undefined;
    readonly asked: () => AskedQuestion | undefined;
    readonly options: ConversationChannelSessionOptions;
    readonly signal: AbortSignal;
  },
): Promise<ConversationsResponse> {
  const { id, seq, entry, keys } = request;
  const { reference, options, signal } = deps;
  const failed = (reason: ConversationAnswerFailure) =>
    ({ id, op: "answer_failed", seq, reason }) as const;
  if (!reference) return failed("not_open");
  if (!options.answer) return failed("forbidden");
  const asked = deps.asked();
  if (asked?.entry !== entry) return failed("stale");
  const open = async () =>
    deps.asked()?.entry === entry &&
    (await options.resolveTerminal(reference, signal))?.state === "working";
  const outcome = await options
    .answer(reference, keys, asked.at, open, signal)
    .catch(() => "unknown" as const);
  return outcome === "sent" ? { id, op: "answered", seq } : failed(outcome);
}
