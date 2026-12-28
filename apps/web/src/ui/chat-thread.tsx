import {
  type ChatSent,
  type ChatSnapshot,
  type ChatTerminal,
  startsWork,
} from "@sigo/conversations/client";
import type { ChatFileChange, ChatStatus, ChatWorking } from "@sigo/daemon-protocol";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type * as React from "react";

import type { SearchChatFiles } from "./chat-composer-menu.tsx";
import { ChatComposer, type ChatComposerHandle, type ComposerTarget } from "./chat-composer.tsx";
import type { ChatDraftSlot } from "./chat-drafts.ts";
import { ChatPanel } from "./chat-panel.tsx";
import { CapsuleButtons, ChatProblem } from "./chat-problem.tsx";
import { ChatBubble, type ChatRowActions } from "./chat-rows.tsx";
import { ChatSide, RunningTime } from "./chat-side.tsx";
import { ChatIntro, ChatSentence, ChatSkeleton } from "./chat-start.tsx";
import { ChatStream } from "./chat-stream.tsx";
import { AnsweredCard, RequestCard } from "./request-card.tsx";
import { useRequestAnswers } from "./use-request-answers.ts";
import { useShownRequest } from "./use-shown-request.ts";

/** A first reply that takes this long is worth a word (ChatThread board, `loadingLong`). */
const LONG_WAIT_MS = 10_000;

const NEXT_STEPS = ["Open a pull request", "Explain it to me"] as const;

/** Files on the terminal's computer, where something can show them. */
export type ChatThreadFiles = Pick<
  ChatRowActions,
  "onOpenFile" | "onViewChanges" | "renderImage"
> & { readonly searchFiles?: SearchChatFiles | undefined };
const NO_FILES: ChatThreadFiles = {};

/**
 * A conversation with an agent (ChatThread board): its rows, and under them one card with what waits and the message
 * field. Everything it says about the conversation comes from the computer; it words nothing itself.
 */
export function ChatThread({
  chat,
  snapshot,
  app,
  agentName: knownName,
  computer,
  folder,
  files = NO_FILES,
  draftSlot,
  focused = false,
}: {
  readonly chat: ChatTerminal;
  readonly snapshot: ChatSnapshot;
  /** The agent's app id and name as the terminal reports them, until the conversation names it. */
  readonly app: string;
  readonly agentName: string;
  readonly computer: string;
  readonly folder: string | undefined;
  readonly files?: ChatThreadFiles | undefined;
  readonly draftSlot: ChatDraftSlot;
  /** The person opened this view just now, so the keyboard goes to it (rule A16). */
  readonly focused?: boolean;
}) {
  const { state, connection, sent } = snapshot;
  const status = state?.status;
  const phase = status?.phase;
  const agentName = state?.agentName || knownName;
  const composer = useRef<ChatComposerHandle>(null);
  const card = useRef<HTMLElement>(null);
  const [blank, setBlank] = useState(true);
  const { request, answered } = useShownRequest(snapshot);
  const answers = useRequestAnswers(request, (id, given) => {
    // The card leaves, and the keyboard goes on in the message field.
    if (card.current?.contains(document.activeElement)) composer.current?.focus();
    return chat.answer(id, given);
  });
  const { question } = answers;
  // The first page follows only the status, and then says with `older` that there are rows.
  const loaded = state !== undefined && (state.rows.length > 0 || !state.older);
  const waitsLong = useAfter(LONG_WAIT_MS, !loaded && connection !== "failed");

  // What opens because it needs the person has the focus on its card, never on a button in it; else the field has it.
  const takeFocus = useEffectEvent((first: boolean) => {
    if (request && composer.current?.blank() !== false) card.current?.focus();
    else if (first) composer.current?.focus();
  });
  useEffect(() => {
    if (focused) takeFocus(true);
  }, [focused]);
  useEffect(() => {
    if (focused && loaded) takeFocus(false);
  }, [focused, loaded]);

  if (connection === "ended")
    return <ChatSentence>This computer no longer trusts this browser.</ChatSentence>;
  const unavailable = phase?.case === "unavailable" ? phase.value : undefined;
  if (unavailable && !unavailable.panel) return <ChatSentence>{unavailable.text}</ChatSentence>;

  const mayType = state?.mayType ?? true;
  const working = phase?.case === "working" ? phase.value : undefined;
  const panel = phase?.case === "panel" ? phase.value : undefined;
  const lastSent = sent.at(-1)?.id;
  const began = sent.filter((message) => startsWork(message, working?.since, state?.clock ?? 0));
  const bubble = ({ id, text, images }: ChatSent) => (
    <ChatBubble key={id} text={text} images={images} renderImage={files.renderImage} />
  );
  const { searchFiles, ...rowActions } = files;
  const undo = (changed: readonly ChatFileChange[]) =>
    void chat.send({ text: undoMessage(changed) }).then((refusal) => {
      if (refusal) draftSlot.giveBack({ text: "", images: [], refusal });
    });
  const say = (words: string) =>
    void chat.send({ text: words }).then((refusal) => {
      if (refusal) draftSlot.giveBack({ text: words, images: [], refusal });
    });
  const finished =
    mayType && phase?.case === "idle" && sent.length === 0 && state?.rows.at(-1)?.end?.files.length;

  const target: ComposerTarget = panel
    ? { kind: "panel", panel }
    : request && question && (question.ownWords || question.several)
      ? {
          kind: "answer",
          id: `${request.id}/${question.id}`,
          words: question.ownWords,
          ticked: question.several ? answers.ticked.length : 0,
          submit: answers.submit,
        }
      : { kind: "message" };

  let top: React.ReactNode;
  if (!loaded && connection === "failed")
    top = (
      <ChatProblem
        title="This conversation did not load"
        actions={[{ label: "Try again", run: chat.retry }]}
      />
    );
  else if (!loaded && waitsLong)
    top = (
      <ChatProblem
        title={`Still waiting for ${computer}`}
        body="It may be asleep or have a weak connection. The chat opens as soon as it replies."
        actions={[{ label: "Try again", run: chat.retry }]}
      />
    );
  else if (request && question)
    top = (
      <RequestCard
        ref={card}
        request={request}
        answers={answers}
        keys={blank}
        onOpenFile={files.onOpenFile}
      />
    );
  else if (answered) top = <AnsweredCard answered={answered} />;
  else if (panel)
    top = <ChatPanel key={panel.id} chat={chat} panel={panel} agentName={agentName} />;
  else if (status?.tasks || status?.background)
    top = (
      <ChatSide
        chat={chat}
        tasks={status.tasks}
        background={status.background}
        clock={state?.clock ?? 0}
        onOpenFile={files.onOpenFile}
      />
    );
  // A device that may only look reads it all and presses nothing.
  if (top && !mayType)
    top = (
      <fieldset disabled className="m-0 min-w-0 border-0 p-0">
        {top}
      </fieldset>
    );

  return (
    <div data-slot="chat-thread" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-card">
      {!loaded ? (
        connection === "failed" ? (
          <div className="flex-1" />
        ) : (
          <ChatSkeleton />
        )
      ) : unavailable?.panel ? (
        <div className="mx-auto flex min-h-0 w-full max-w-180 flex-1 flex-col">
          <ChatPanel
            chat={chat}
            panel={unavailable.panel}
            agentName={agentName}
            title="Shown as in the terminal"
            text={unavailable.text}
            whole
          />
        </div>
      ) : phase?.case === "notStarted" && sent.length === 0 && state.rows.length === 0 ? (
        <ChatIntro
          agent={state.agent || app}
          agentName={agentName}
          folder={folder}
          onIdea={mayType ? (idea) => composer.current?.fill(idea) : undefined}
        />
      ) : (
        <ChatStream
          // Another conversation in the same terminal starts at its end.
          key={state.conversation}
          chat={chat}
          rows={state.rows}
          ownSend={lastSent}
          onLoadOlder={state.older ? chat.loadOlder : undefined}
          {...rowActions}
          onUndo={mayType && !working ? undo : undefined}
        >
          {began.map(bubble)}
          {working && <NowLine working={working} clock={state.clock} />}
          <Queued status={state.status} />
          {sent.filter((message) => !began.includes(message)).map(bubble)}
          {sent.length > 0 && !working && !request && !panel && (
            <div role="status" className="self-start text-body-lg">
              <span className="chat-light">Starting</span>
            </div>
          )}
        </ChatStream>
      )}
      {/* A request takes no focus on Web; it is said instead (rule A17). */}
      <p role="status" className="sr-only">
        {request && question
          ? `Waiting for reply: ${question.text}`
          : panel && (panel.title || `${agentName} shows something to answer on its own screen.`)}
      </p>
      <div className="mx-auto box-border flex max-h-[85%] min-h-0 w-full max-w-180 flex-col gap-1 px-5 pb-2">
        {/* After a turn that changed files the agent gets these words and nothing more (decision 0169). */}
        {Boolean(finished) && (
          <CapsuleButtons
            className="px-2 pb-1"
            actions={NEXT_STEPS.map((words) => ({ label: words, run: () => say(words) }))}
          />
        )}
        {mayType ? (
          <ChatComposer
            ref={composer}
            chat={chat}
            agentName={agentName}
            folder={folder}
            status={status}
            target={target}
            top={top}
            draftSlot={draftSlot}
            searchFiles={searchFiles}
            onBlank={setBlank}
          />
        ) : (
          top && (
            <div className="overflow-y-auto rounded-panel bg-surface-popover shadow-composer">
              {top}
            </div>
          )
        )}
      </div>
    </div>
  );
}

/** What runs now: its words with the light, then how long the turn has taken. Not announced each second. */
function NowLine({
  working: { line, since },
  clock,
}: {
  readonly working: ChatWorking;
  readonly clock: number;
}) {
  return (
    <div
      data-slot="chat-now"
      className="flex max-w-full items-baseline gap-2 self-start text-body-lg"
    >
      <span className="sr-only">Working: </span>
      <span className="chat-light min-w-0 truncate">{line}</span>
      {since > 0 && (
        <span className="flex-none text-fg-subtle tabular-nums">
          <RunningTime since={since} clock={clock} />
        </span>
      )}
    </div>
  );
}

/** Messages that the agent holds until its turn ends. */
function Queued({ status: { queued } }: { readonly status: ChatStatus }) {
  return queued.map(({ id, text }) => (
    <div key={id} className="flex flex-col gap-1.5">
      <ChatBubble text={text} />
      <span className="self-end text-label text-fg-subtle">Waits for this turn to end</span>
    </div>
  ));
}

/** True once `waits` has been true for this long without a break. */
function useAfter(ms: number, waits: boolean): boolean {
  const [over, setOver] = useState(false);
  if (over && !waits) setOver(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setOver(true), ms);
    return () => clearTimeout(timer);
  }, [ms, waits]);
  return over;
}

/** Undo asks the agent to restore the files (decision 0150), so it works with every agent. */
function undoMessage(files: readonly ChatFileChange[]): string {
  const list = files.map(({ path }) => `- ${path}`).join("\n");
  const these = files.length === 1 ? "this file" : `these ${files.length} files`;
  return `Undo the changes you made to ${these} in your last turn and restore them to their previous state:\n${list}`;
}
