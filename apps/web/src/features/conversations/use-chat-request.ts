import type { ConversationAnswerFailure, ConversationEntry } from "@sigo/conversations/contract";
import {
  chatAnswerKeys,
  chatAsked,
  chatPrompt,
  chatPromptKeys,
  promptIdentity,
  type ChatPrompt,
} from "@sigo/conversations/headless";
import {
  previewProtoInbox,
  ProtoInboxControlDeniedError,
  replyProtoInbox,
} from "@sigo/terminals/client";
import type { InboxEntry, InboxRequest, QuickReplySend } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import type { ChatRequest, RequestSettled } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { keyInput, keysInput, requestKey, settledFrom } from "./chat-request.ts";

/** How long a request answered elsewhere stays, settled, before it leaves ("for a moment", decision 0092). */
export const SETTLED_MS = 2_500;

/** How often a card with bare keys reads the terminal's last lines again, so they show the prompt as it is now. */
export const TAIL_REFRESH_MS = 1_000;

/** A read that takes longer counts as failed: its card would show lines nobody checked for that long. */
const TAIL_DEADLINE_MS = 5_000;

interface Card {
  readonly key: string;
  /** The Inbox request it answers; absent for a question the agent did not stop for (`prompt.asked`). */
  readonly request?: InboxRequest | undefined;
  /** What the agent's adapter knows of the request (decision 0131), kept so a settled card still names the answer. */
  readonly prompt: ChatPrompt;
  /** Names the exact question: an agent can ask again within one Inbox request. Absent while only Inbox knows of it. */
  readonly identity?: string | undefined;
  /** The question is only the terminal's title (no prompt text), such as Codex's `Action Required | …`. */
  readonly titled?: boolean | undefined;
}

/** `live`: the current request. `checking`: it went away; the computer is asked who answered. `settled`: answered elsewhere. */
type Shown =
  | { readonly phase: "live" | "checking"; readonly card: Card }
  | { readonly phase: "settled"; readonly card: Card; readonly settled: RequestSettled };

export interface ChatRequestState {
  /** The card for the Chat view, or undefined when the terminal is not waiting on a request Chat can verify. */
  readonly request: ChatRequest | undefined;
  readonly onKey: (key: string) => void;
  /** Several questions answered together (decision 0141): each question's picked option keys, in order. */
  readonly onAnswer: (picks: readonly (readonly string[])[]) => void;
}

export interface ChatRequestOptions {
  readonly client: Pick<EnvironmentClient, "rpc">;
  readonly entry: InboxEntry | undefined;
  readonly attention: { readonly since: number | null } | undefined;
  /** False while Chat is out of sight: the card stays as it is, takes no answer, and asks the computer nothing. */
  readonly enabled: boolean;
  /** The open conversation's entries, where the agent's adapter reports the request's options. */
  readonly entries?: readonly ConversationEntry[] | undefined;
  /** Answers a question the agent did not stop for (`useTerminalChat`'s `answer`). */
  readonly answer?:
    | ((entry: string, keys: readonly string[]) => Promise<"sent" | ConversationAnswerFailure>)
    | undefined;
  /** Says how an answer of this device went, `unknown` when nobody can tell whether it arrived. */
  readonly onOutcome?: ((outcome: "sent" | ConversationAnswerFailure) => void) | undefined;
}

/** One question, or it cannot be told: the options can arrive after the request, and leave before it does. */
function sameQuestion(a: Card | undefined, b: Card | undefined): boolean {
  return (
    a !== undefined &&
    a.key === b?.key &&
    (a.identity === undefined || b.identity === undefined || a.identity === b.identity)
  );
}

function settle(card: Card, settled: RequestSettled | undefined): Shown | undefined {
  return settled && { phase: "settled", card, settled };
}

/** Sends one key through Quick reply: delivered, settled elsewhere first (with who), forbidden, gone, or failed with an unknown outcome. */
async function sendKey(
  client: Pick<EnvironmentClient, "rpc">,
  request: InboxRequest,
  input: QuickReplySend,
  identity: string | undefined,
): Promise<
  | { sent: true }
  | { sent: false; forbidden: true }
  | { sent: false; settled: RequestSettled | undefined }
  | undefined
> {
  try {
    const result = await replyProtoInbox(client.rpc, request, input, undefined, identity);
    if (result.status === "sent") return { sent: true };
    return { sent: false, settled: settledFrom(result) };
  } catch (error) {
    if (error instanceof ProtoInboxControlDeniedError) return { sent: false, forbidden: true };
    return undefined;
  }
}

/** A question the agent did not stop for, keyed by its message; none once this device answered it. */
function askedCard(prompt: ChatPrompt | undefined, answered: Card | undefined): Card | undefined {
  const key = prompt?.asked === undefined ? undefined : JSON.stringify(["asked", prompt.asked]);
  return prompt && key !== undefined && key !== answered?.key ? { key, prompt } : undefined;
}

/**
 * The request card in a pane's Chat view (ADR-0012, decision 0092). Keys go through Quick reply, which checks the request is
 * still current before sending. When the request goes away without this device answering it, the computer is asked who did,
 * and the card stays settled for a moment before it leaves. A question the agent asked without stopping for it has no
 * Inbox request: it shows from the conversation while the agent works, and its keys go through the conversation, which
 * checks it is still open (decision 0131).
 */
export function useChatRequest({
  client,
  entry,
  attention,
  enabled,
  entries,
  answer,
  onOutcome,
}: ChatRequestOptions): ChatRequestState {
  const [shown, setShown] = useState<Shown>();
  // Questions: the reply in flight (taps wait for it), and the last one this device delivered (that card just leaves).
  const [sending, setSending] = useState<Card>();
  const [answered, setAnswered] = useState<Card>();
  // `lines` is absent while the last read failed: the agent may be asking something else by then, and such a card
  // names no question to the computer, so it offers no key until the lines are back.
  const [tail, setTail] = useState<{
    readonly key: string;
    readonly lines?: readonly string[] | undefined;
  }>();
  const waiting = entry?.state === "needs_you" ? entry.request : undefined;
  const prompt =
    waiting && entry && chatPrompt(entries, { ...entry, blockedAt: waiting.blockedAt });
  const live: Card | undefined =
    waiting && prompt && entry
      ? {
          key: requestKey(waiting),
          request: waiting,
          prompt,
          identity: promptIdentity(prompt),
          titled: !entry.message,
        }
      : askedCard(
          entries ? chatAsked(entries, entry?.state === "in_progress") : undefined,
          answered,
        );

  // Follow the Inbox while rendering: a new request shows at once; one that went away is checked unless this device answered it.
  // A request known to be settled stays settled even if the Inbox has not caught up yet.
  const settledHere = shown?.phase === "settled" && sameQuestion(shown.card, live);
  if (!enabled) {
    // Lines that nobody reads again say nothing about what the agent asks by the time Chat shows.
    if (tail) setTail(undefined);
  } else if (
    live &&
    !settledHere &&
    (shown?.phase !== "live" ||
      shown.card.key !== live.key ||
      // The conversation can bring the options a moment after Inbox reports the request.
      JSON.stringify(shown.card.prompt) !== JSON.stringify(live.prompt))
  ) {
    setShown({ phase: "live", card: live });
  } else if (!live && shown?.phase === "live") {
    // Only an Inbox request can be asked who answered it.
    const ask = !sameQuestion(answered, shown.card) && shown.card.request;
    setShown(ask ? { phase: "checking", card: shown.card } : undefined);
  }

  // A reply of ours in flight answers the question itself.
  const checking =
    enabled && shown?.phase === "checking" && !sameQuestion(sending, shown.card)
      ? shown.card
      : undefined;
  useEffect(() => {
    const request = checking?.request;
    if (!checking || !request) return;
    const controller = new AbortController();
    const done = (next: Shown | undefined) => {
      if (controller.signal.aborted) return;
      setShown((current) =>
        current?.phase === "checking" && current.card === checking ? next : current,
      );
    };
    previewProtoInbox(client.rpc, request, controller.signal).then(
      (preview) =>
        done(preview.status === "current" ? undefined : settle(checking, settledFrom(preview))),
      () => done(undefined),
    );
    return () => controller.abort();
  }, [checking, client]);

  const settled = shown?.phase === "settled" ? shown : undefined;
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(
      () => setShown((current) => (current === settled ? undefined : current)),
      SETTLED_MS,
    );
    return () => clearTimeout(timer);
  }, [settled]);

  // Without options the card offers bare keys; the terminal's last lines (as Quick reply shows them) say what they
  // answer. They are read again while the card shows: an agent can redraw or ask its next prompt (Codex asks once per
  // tool call) without core seeing it stop waiting, and an answered prompt must not stay on the card.
  const bare = (card: Card) =>
    !card.prompt.options && !card.prompt.inTerminal && !card.prompt.questions;
  const peek = enabled && shown?.phase === "live" && bare(shown.card) ? shown.card : undefined;
  useEffect(() => {
    const request = peek?.request;
    if (!peek || !request) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      const deadline = AbortSignal.timeout(TAIL_DEADLINE_MS);
      return previewProtoInbox(
        client.rpc,
        request,
        AbortSignal.any([controller.signal, deadline]),
      ).then(
        (preview) => {
          if (controller.signal.aborted || preview.status !== "current") return;
          setTail((current) =>
            current?.key === peek.key && current.lines?.join("\n") === preview.tail.join("\n")
              ? current
              : { key: peek.key, lines: preview.tail },
          );
          timer = setTimeout(read, TAIL_REFRESH_MS);
        },
        () => {
          if (controller.signal.aborted) return;
          setTail({ key: peek.key });
          timer = setTimeout(read, TAIL_REFRESH_MS);
        },
      );
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [peek, client]);

  const now = useNow(enabled && shown?.phase === "live" && attention?.since != null);

  function onKey(key: string) {
    if (shown?.phase === "live") send(shown.card, chatPromptKeys(shown.card.prompt, key));
  }

  function onAnswer(picks: readonly (readonly string[])[]) {
    if (shown?.phase === "live") send(shown.card, chatAnswerKeys(shown.card.prompt, picks));
  }

  function send(card: Card, keys: readonly string[]) {
    if (sending || !enabled) return;
    const { request } = card;
    if (request && bare(card) && !(tail?.key === card.key && tail.lines)) return;
    if (!request) {
      const asked = card.prompt.asked;
      if (asked === undefined || !answer) return;
      setSending(card);
      void answer(asked, keys).then((outcome) => {
        setSending(undefined);
        // Answered, or closed already: either way it leaves. Codex holds an answer until its next step, so the
        // conversation can show the question open a while longer.
        if (outcome === "sent" || outcome === "stale") setAnswered(card);
        onOutcome?.(outcome);
      });
      return;
    }
    // One key goes as a key, which every computer takes; several as a sequence (decision 0141).
    const input = keys.length === 1 && keys[0] !== undefined ? keyInput(keys[0]) : keysInput(keys);
    if (!input) return;
    setSending(card);
    void sendKey(client, request, input, card.identity).then((outcome) => {
      setSending(undefined);
      if (outcome?.sent) {
        setAnswered(card);
        onOutcome?.("sent");
      } else if (!outcome) onOutcome?.("unknown");
      else if ("forbidden" in outcome) onOutcome?.("forbidden");
      setShown((current) => {
        if (!current || !sameQuestion(current.card, card) || current.phase === "settled")
          return current;
        // Someone else answered first: the settled card is the feedback (decision 0092).
        if (outcome && !outcome.sent && "settled" in outcome)
          return settle(current.card, outcome.settled);
        return current.phase === "checking" ? undefined : current;
      });
    });
  }

  // `asked` and the keys around several questions' picks are how this hook answers, not something the card draws.
  const {
    asked: _asked,
    start: _start,
    next: _next,
    submit: _submit,
    source: _source,
    ...content
  } = shown?.card.prompt ?? { question: "" };
  const read = shown && bare(shown.card) && tail?.key === shown.card.key ? tail : undefined;
  const shownTail = read?.lines;
  return {
    request: shown && {
      ...content,
      // A title says which session waits, not what it asks; the terminal's lines say that.
      ...(shownTail && shown.card.titled && { question: "" }),
      ...(shownTail && { tail: shownTail }),
      ...(read && !shownTail && { inTerminal: true }),
      waitedSince: attention?.since ?? null,
      now,
      ...(shown.phase === "settled" && { settled: shown.settled }),
    },
    onKey,
    onAnswer,
  };
}
