import type { ChatSnapshot } from "@sigo/conversations/client";
import type { ChatRequest } from "@sigo/daemon-protocol";
import type { InboxEntry } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent } from "react";

import { AgentMark, Button } from "../../ui/index.ts";
import { AnsweredCard, RequestCard } from "../../ui/request-card.tsx";
import { useRequestAnswers } from "../../ui/use-request-answers.ts";
import { openAsChat } from "../conversations/use-chat-view.ts";
import { useOpenTerminalPane } from "../environment/use-open-terminal-pane.ts";
import { useAccountInbox } from "./account-inbox.ts";
import { saidOf } from "./held-answers.ts";
import { entryFolder } from "./inbox-view.ts";

/** How long a card that somebody else answered says so (rule A13). */
const ANSWERED_MS = 2_500;
/** The Inbox can lose a request a moment before its chat says who answered it. */
const GRACE_MS = 500;

/** An agent that needs you, on the first page: who asks, where, and the question with its options (rule A1). */
export function WaitingCard({
  entry,
  asked,
  reading,
  chat,
  computer,
  problem,
  gone,
  onLeft,
}: {
  readonly entry: InboxEntry;
  /** What it asks; undefined for an agent whose own screen has to be seen. */
  readonly asked: ChatRequest | undefined;
  /** What it asks may still arrive. */
  readonly reading: boolean;
  readonly chat: ChatSnapshot | undefined;
  readonly computer: string;
  /** Why the last answer did not get through. */
  readonly problem: string | undefined;
  /** It no longer waits, and this page did not answer it. */
  readonly gone: boolean;
  readonly onLeft: () => void;
}) {
  const { answers: held, clientFor, mark } = useAccountInbox();
  const openTerminal = useOpenTerminalPane();
  const { request, reference } = entry;
  const last = chat?.state?.status.answered;
  const answered =
    gone && last && last.requestId === asked?.id && last.requestId !== chat?.answeredHere
      ? last
      : undefined;
  const leave = useEffectEvent(onLeft);
  const leavesAfter = gone ? (answered ? ANSWERED_MS : GRACE_MS) : undefined;
  useEffect(() => {
    if (leavesAfter === undefined) return;
    const timer = setTimeout(() => leave(), leavesAfter);
    return () => clearTimeout(timer);
  }, [leavesAfter]);
  const answers = useRequestAnswers(asked, async (question, given) => {
    if (!request || gone) return undefined;
    const labels = given.flatMap(({ questionId, optionIds = [] }) =>
      (asked?.questions.find(({ id }) => id === questionId)?.options ?? [])
        .filter(({ id }) => optionIds.includes(id))
        .map(({ label }) => label),
    );
    held.hold({
      request,
      question,
      said: saidOf(entry),
      answers: given,
      text: labels.join(", "),
      whose: `${entry.title} on ${computer}`,
    });
    return undefined;
  });
  /** To the chat, where everything an agent asks can be finished (rule A4). */
  function open() {
    openAsChat(clientFor(reference.environmentId), reference);
    openTerminal(reference);
    if (!entry.mark.read) mark(entry, "read");
  }
  const { question, ticked } = answers;
  const said =
    entry.state === "error" ? (entry.message ?? "The agent stopped on an error.") : saidOf(entry);
  return (
    <li
      aria-label={entry.title}
      data-slot="waiting-card"
      data-terminal-id={reference.terminalId}
      className="ring-hairline flex flex-col overflow-hidden rounded-card bg-surface-card pt-3 shadow-rest ring-line-hair"
    >
      <div className="flex min-w-0 items-center gap-2 px-4.5">
        <AgentMark agent={entry.agent} fallback="agent" />
        <span className="min-w-0 truncate text-body font-medium text-fg">{entry.title}</span>
        <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">
          {[entryFolder(entry), computer].filter(Boolean).join(" · ")}
        </span>
      </div>
      {problem && (
        <p role="alert" className="m-0 mt-2 px-4.5 text-body text-danger">
          {problem}
        </p>
      )}
      {answered ? (
        <AnsweredCard answered={answered} />
      ) : (
        <>
          {asked && question ? (
            <RequestCard request={asked} answers={answers} />
          ) : (
            <p className="m-0 px-4.5 pt-2 text-body-xl leading-5.5 font-semibold wrap-anywhere text-fg">
              {said}
            </p>
          )}
          {!gone && !reading && (
            <div className="flex gap-2 px-2.5 pt-1 pb-3">
              {question?.several && (
                <Button
                  type="button"
                  size="small"
                  disabled={ticked.length === 0}
                  aria-label={`Send ${ticked.length} ${ticked.length === 1 ? "answer" : "answers"}`}
                  onClick={() => void answers.submit("")}
                >
                  {ticked.length > 0 ? `Send ${ticked.length}` : "Send"}
                </Button>
              )}
              <Button type="button" variant="ghost" size="small" onClick={open}>
                Open
              </Button>
            </div>
          )}
        </>
      )}
    </li>
  );
}
