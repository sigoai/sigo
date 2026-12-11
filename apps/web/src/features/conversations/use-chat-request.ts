import type { ConversationAsk } from "@sigo/conversations/contract";
import { chatQuestionOptions, type ChatPermission } from "@sigo/conversations/headless";
import type { InboxEntry, InboxRequest, QuickReplyInput } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import { toast, type ChatRequest, type RequestSettled } from "../../ui/index.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { previewRequest, replyToRequest } from "../inbox/inbox-api.ts";
import { useNow } from "../workbench/use-now.ts";
import { keyInput, requestKey, settledFrom } from "./chat-request.ts";

/** How long a request answered elsewhere stays, settled, before it leaves ("for a moment", decision 0092). */
export const SETTLED_MS = 2_500;

interface Card {
  readonly key: string;
  readonly request: InboxRequest;
  readonly question: string;
  /** A Chat bridge's permission request: its options and tool, kept so a settled card still names the answer. */
  readonly permission?: ChatPermission | undefined;
  /** Claude Code's question tool: the question, header and options as it asks them (decision 0119 §6). */
  readonly ask?: ConversationAsk | undefined;
}

/** `live`: the current request. `checking`: it went away; the computer is asked who answered. `settled`: answered elsewhere. */
type Shown =
  | { readonly phase: "live" | "checking"; readonly card: Card }
  | { readonly phase: "settled"; readonly card: Card; readonly settled: RequestSettled };

export interface ChatRequestState {
  /** The card for the Chat view, or undefined when the terminal is not waiting on a request Chat can verify. */
  readonly request: ChatRequest | undefined;
  readonly onKey: (key: string) => void;
}

function settle(card: Card, settled: RequestSettled | undefined): Shown | undefined {
  return settled && { phase: "settled", card, settled };
}

/** Sends one key through Quick reply: delivered, settled elsewhere first (with who), gone, or failed with an unknown outcome. */
async function sendKey(
  client: EnvironmentClient,
  request: InboxRequest,
  input: QuickReplyInput,
): Promise<{ sent: true } | { sent: false; settled: RequestSettled | undefined } | undefined> {
  try {
    const result = await replyToRequest(client, request, input);
    if (result.status === "sent") return { sent: true };
    return { sent: false, settled: settledFrom(result, client.target.via === "local") };
  } catch {
    return undefined;
  }
}

/**
 * The request card in a pane's Chat view (ADR-0012, decision 0092). Keys go through Quick reply, which checks the request is
 * still current before sending. When the request goes away without this device answering it, the computer is asked who did,
 * and the card stays settled for a moment before it leaves.
 */
export function useChatRequest(
  client: EnvironmentClient,
  entry: InboxEntry | undefined,
  attention: { readonly since: number | null } | undefined,
  enabled: boolean,
  /** The conversation's waiting permission request, from a Chat bridge (`chatPermission`). */
  permission?: ChatPermission,
  /** The question Claude Code's question tool waits on (`chatQuestion`). */
  ask?: ConversationAsk,
): ChatRequestState {
  const live: Card | undefined =
    enabled && entry?.state === "blocked" && entry.request
      ? {
          key: requestKey(entry.request),
          request: entry.request,
          question: entry.message ?? entry.title,
          ...(permission && { permission }),
          ...(!permission && ask && { ask }),
        }
      : undefined;
  const [shown, setShown] = useState<Shown>();
  // Request keys: the reply in flight (taps wait for it), and the last one this device delivered (that card just leaves).
  const [sending, setSending] = useState<string>();
  const [answered, setAnswered] = useState<string>();
  const local = client.target.via === "local";

  // Follow the Inbox while rendering: a new request shows at once; one that went away is checked unless this device answered it.
  // A request known to be settled stays settled even if the Inbox has not caught up yet.
  const settledHere = shown?.phase === "settled" && shown.card.key === live?.key;
  if (
    live &&
    !settledHere &&
    (shown?.phase !== "live" ||
      shown.card.key !== live.key ||
      shown.card.question !== live.question ||
      // The conversation can bring a bridge's options, or the question tool's, a moment after Inbox reports the request.
      (shown.card.permission === undefined) !== (live.permission === undefined) ||
      shown.card.ask?.question !== live.ask?.question)
  ) {
    setShown({ phase: "live", card: live });
  } else if (!live && shown?.phase === "live") {
    setShown(
      enabled && answered !== shown.card.key ? { phase: "checking", card: shown.card } : undefined,
    );
  }

  // A reply of ours in flight answers the question itself.
  const checking =
    shown?.phase === "checking" && sending !== shown.card.key ? shown.card : undefined;
  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    const done = (next: Shown | undefined) => {
      if (controller.signal.aborted) return;
      setShown((current) =>
        current?.phase === "checking" && current.card === checking ? next : current,
      );
    };
    previewRequest(client, checking.request, controller.signal).then(
      (preview) =>
        done(
          preview.status === "current" ? undefined : settle(checking, settledFrom(preview, local)),
        ),
      () => done(undefined),
    );
    return () => controller.abort();
  }, [checking, client, local]);

  const settled = shown?.phase === "settled" ? shown : undefined;
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(
      () => setShown((current) => (current === settled ? undefined : current)),
      SETTLED_MS,
    );
    return () => clearTimeout(timer);
  }, [settled]);

  // Without a bridge's options the card offers bare keys; the terminal's last lines (as Quick reply shows them) say
  // what they answer. shortcut: read once per request, so a prompt redrawn while waiting is not followed.
  const [tail, setTail] = useState<{ readonly key: string; readonly lines: readonly string[] }>();
  const peek =
    shown?.phase === "live" && !shown.card.permission && !shown.card.ask ? shown.card : undefined;
  useEffect(() => {
    if (!peek) return;
    const controller = new AbortController();
    previewRequest(client, peek.request, controller.signal).then(
      (preview) => {
        if (!controller.signal.aborted && preview.status === "current")
          setTail({ key: peek.key, lines: preview.tail });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [peek, client]);

  const now = useNow(enabled && shown?.phase === "live" && attention?.since != null);

  function onKey(key: string) {
    const input = keyInput(key);
    if (shown?.phase !== "live" || !input || sending) return;
    const { card } = shown;
    setSending(card.key);
    void sendKey(client, card.request, input).then((outcome) => {
      setSending(undefined);
      if (outcome?.sent) setAnswered(card.key);
      else if (!outcome)
        toast.error("Could not confirm the key reached the terminal. Check the terminal first.");
      setShown((current) => {
        if (current?.card.key !== card.key || current.phase === "settled") return current;
        // Someone else answered first: the settled card is the feedback (decision 0092).
        if (outcome && !outcome.sent) return settle(current.card, outcome.settled);
        return current.phase === "checking" ? undefined : current;
      });
    });
  }

  const { ask: asked } = shown?.card ?? {};
  return {
    request: shown && {
      question: asked?.question ?? shown.card.question,
      ...(asked?.header && { header: asked.header }),
      ...(asked &&
        (asked.several ? { inTerminal: true } : { options: chatQuestionOptions(asked) })),
      ...(shown.card.permission && {
        options: shown.card.permission.options,
        tool: shown.card.permission.tool,
      }),
      ...(!shown.card.permission && !asked && tail?.key === shown.card.key && { tail: tail.lines }),
      waitedSince: attention?.since ?? null,
      now,
      ...(shown.phase === "settled" && { settled: shown.settled }),
    },
    onKey,
  };
}
