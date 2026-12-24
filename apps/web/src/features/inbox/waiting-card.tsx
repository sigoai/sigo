import { chatAnswerKeys, chatPromptKeys } from "@sigo/conversations/headless";
import { previewProtoInbox } from "@sigo/terminals/client";
import type { InboxEntry } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useState } from "react";

import { AgentMark, Button, RequestCard, type RequestSettled } from "../../ui/index.ts";
import { settledFrom } from "../conversations/chat-request.ts";
import { SETTLED_MS } from "../conversations/use-chat-request.ts";
import { useOpenTerminalPane } from "../environment/use-open-terminal-pane.ts";
import { useAccountInbox } from "./account-inbox.ts";
import { replyInput, saidOf, type EntryQuestion } from "./entry-question.ts";
import { entryFolder } from "./inbox-view.ts";

const ASK_TIMEOUT_MS = 10_000;

/** The request went away without this browser: says for a moment who answered it, then leaves (rule A13). */
function useSettled(
  { reference, request }: InboxEntry,
  gone: boolean,
  onLeft: () => void,
): RequestSettled | undefined {
  const { clientFor } = useAccountInbox();
  const [settled, setSettled] = useState<RequestSettled>();
  const ask = useEffectEvent((signal: AbortSignal) => {
    if (!request) return Promise.resolve(undefined);
    return previewProtoInbox(clientFor(reference.environmentId).connectedRpc, request, signal).then(
      (preview) => (preview.status === "current" ? undefined : settledFrom(preview)),
      () => undefined,
    );
  });
  const leave = useEffectEvent(onLeft);
  useEffect(() => {
    if (!gone) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    void ask(AbortSignal.any([controller.signal, AbortSignal.timeout(ASK_TIMEOUT_MS)])).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setSettled(answer);
        timer = setTimeout(leave, answer ? SETTLED_MS : 0);
      },
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
      setSettled(undefined);
    };
  }, [gone]);
  return settled;
}

/** An agent that needs you, on the first page: who asks, where, since when, and the options (A1). */
export function WaitingCard({
  entry,
  question: { prompt, identity },
  reading,
  computer,
  problem,
  gone,
  onLeft,
}: {
  entry: InboxEntry;
  question: EntryQuestion;
  /** The options may still arrive. */
  reading: boolean;
  computer: string;
  /** Why the last answer did not get through. */
  problem: string | undefined;
  /** It no longer waits, and this browser did not answer it. */
  gone: boolean;
  onLeft: () => void;
}) {
  const { answers, mark, now } = useAccountInbox();
  const openTerminal = useOpenTerminalPane();
  const settled = useSettled(entry, gone, onLeft);
  const { request } = entry;
  function open() {
    openTerminal(entry.reference);
    if (!entry.mark.read) mark(entry, "read");
  }
  function hold(keys: readonly string[], text: string) {
    const input = replyInput(keys);
    if (gone || !request || identity === undefined || !input) return;
    answers.hold({
      request,
      question: identity,
      said: saidOf(entry),
      input,
      text,
      whose: `${entry.title} on ${computer}`,
    });
  }
  function answer(key: string) {
    const option = prompt.options?.find((item) => item.key === key);
    if (option) hold(chatPromptKeys(prompt, key), option.text);
  }
  function answerAll(picks: readonly (readonly string[])[]) {
    const words = prompt.questions?.flatMap(({ options }, index) =>
      options.filter(({ key }) => picks[index]?.includes(key)).map(({ text }) => text),
    );
    hold(chatAnswerKeys(prompt, picks), words?.join(", ") ?? "");
  }
  return (
    <li
      aria-label={entry.title}
      data-slot="waiting-card"
      data-terminal-id={entry.reference.terminalId}
      className="ring-hairline flex flex-col gap-2 rounded-card bg-surface-card px-3 py-3 shadow-rest ring-line-hair"
    >
      <div className="flex min-w-0 items-center gap-2 px-1">
        <AgentMark agent={entry.agent} fallback="agent" />
        <span className="min-w-0 truncate text-body font-medium text-fg">{entry.title}</span>
        <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">
          {[entryFolder(entry), computer].filter(Boolean).join(" · ")}
        </span>
      </div>
      {problem && (
        <p role="alert" className="m-0 px-1 text-label text-danger">
          {problem}
        </p>
      )}
      {entry.state === "error" ? (
        <div className="flex flex-col items-start gap-2 px-1">
          <p className="m-0 text-body text-fg">
            {entry.message ?? "The agent stopped on an error."}
          </p>
          <Button type="button" variant="secondary" size="small" onClick={open}>
            Open terminal
          </Button>
        </div>
      ) : (
        <>
          {reading ? (
            <p className="m-0 px-1 text-body-xl leading-5.5 font-medium text-fg">
              {prompt.question}
            </p>
          ) : (
            <RequestCard
              // Another question starts with nothing picked.
              key={identity}
              waitedSince={entry.since}
              now={now}
              question={prompt.question}
              header={prompt.header}
              {...(identity === undefined
                ? { inTerminal: true }
                : { options: prompt.options, questions: prompt.questions, tool: prompt.tool })}
              settled={settled}
              onKey={answer}
              onAnswer={answerAll}
              onTerminal={open}
            />
          )}
          {(reading || identity !== undefined) && !settled && (
            <Button
              type="button"
              variant="ghost"
              size="small"
              className="self-start"
              onClick={open}
            >
              Open terminal
            </Button>
          )}
        </>
      )}
    </li>
  );
}
