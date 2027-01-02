// The Chat view on a phone and a tablet (IOSChat and IPadPortrait boards, decisions 0198 and 0199): the conversation,
// which follows its latest row while the reader is at the end, and one card at the bottom for whatever needs the
// person. It draws the state the Host daemon computed and holds only what this device adds (ADR-0102).
import {
  type ChatSent,
  type ChatSnapshot,
  type ChatTerminal,
  dayLabel,
  startsWork,
} from "@sigo/conversations/client";
import type { ChatRequest, ChatStatus } from "@sigo/daemon-protocol";
import type { SearchChatFiles } from "@sigo/files/client";
import { Fragment, useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Platform, Text, View } from "react-native";
import { KeyboardChatScrollView } from "react-native-keyboard-controller";

import { READING_COLUMN } from "../../foundation/readingColumn.ts";
import { softTap, useTapWhenItWaits } from "../../foundation/softTap.ts";
import { ChatSurface, type ChatSurfaceLayout } from "../chat/ChatSurface.tsx";
import { useChatAnswer } from "../request-card/useChatAnswer.ts";
import { ChatBottom, pressOf, type ChatDictation } from "./ChatBottom.tsx";
import { useChatBottomInset } from "./ChatBottomCard.tsx";
import { CardSpace, ChatLoading, ChatPage } from "./ChatEmpty.tsx";
import { AfterAnswer, TurnResult, type ChatNext } from "./ChatNextStep.tsx";
import { ChatPanelView } from "./ChatPanelView.tsx";
import { ChatRowView, ChatWorkingLine, ChatYouBubble, type ReadChatPicture } from "./ChatRows.tsx";
import { useChatCompose, type ChatDraft } from "./useChatCompose.ts";
import { useChatFollow } from "./useChatFollow.ts";
import { useChatOlder } from "./useChatOlder.tsx";
import { useChatPicks } from "./useChatPicks.ts";

/** The number keys of an attached keyboard, 1 to 9, while no native view has them. */
export type ChatNumberKeys = (onDigit: (digit: number) => void) => () => void;

export interface ChatThreadProps extends ChatDraft {
  readonly chat: ChatTerminal | undefined;
  readonly snapshot: ChatSnapshot;
  /** The computer's name. */
  readonly computer: string;
  /** The account says that the computer is offline. */
  readonly offline?: boolean | undefined;
  /** The agent's name until the conversation says it. */
  readonly agentName: string;
  /** The time, for the names of the days. */
  readonly now: number;
  /** The folder the agent works in. */
  readonly folder?: string | undefined;
  readonly readPicture?: ReadChatPicture | undefined;
  /** Files for `@`; without it, `@` is plain text. */
  readonly searchFiles?: SearchChatFiles | undefined;
  /** Shows the terminal's changes, at one file when given. */
  readonly onOpenChanges?: ((file?: string) => void) | undefined;
  /** What else waits for the person, for after an answer. */
  readonly next?: ChatNext | undefined;
  /** The last turn ended after the person last looked, so its result comes first (rule T20). */
  readonly newResult?: boolean | undefined;
  /** What the person said about that result on another page. */
  readonly verdict?: "good" | "change" | undefined;
  /** Left out where this device cannot dictate. */
  readonly dictation?: ChatDictation | undefined;
  /** Back to Terminals. Omitted where that list stays on the screen. */
  readonly onHome?: (() => void) | undefined;
  /** Given while a keyboard is attached. */
  readonly numberKeys?: ChatNumberKeys | undefined;
}

export function ChatThread({
  chat,
  snapshot,
  computer,
  offline = false,
  agentName: knownName,
  now,
  folder,
  draft,
  onDraftChange,
  pictures,
  keepSent,
  readPicture,
  searchFiles,
  onOpenChanges,
  next,
  newResult = false,
  verdict,
  dictation,
  onHome,
  numberKeys,
}: ChatThreadProps) {
  const { state, sent, connection, answeredHere } = snapshot;
  const agentName = state?.agentName || knownName;
  const rows = state?.rows ?? [];
  const status = state?.status;
  const phase = status?.phase;
  const request = waitingRequest(status, answeredHere);
  /** A question was answered here or a result was good, and no message went out after it. */
  const [settled, setSettled] = useState(false);
  /** The turn whose result card is closed, and whether that was to write about it. */
  const [decided, setDecided] = useState<{ readonly row: string; readonly writes: boolean }>();
  const answering = useChatAnswer(
    request,
    chat && state?.mayType
      ? async (id, answers) => {
          softTap();
          const refusal = await chat.answer(id, answers);
          if (!refusal) setSettled(true);
          return refusal;
        }
      : undefined,
  );
  const older = useChatOlder(chat, state?.older === true);
  // An agent that asks before it said anything has begun, so the page to start on is not for it.
  const asks = request !== undefined || phase?.case === "panel";
  useTapWhenItWaits(asks, state !== undefined && connection === "live");
  const listShown = rows.length > 0 || sent.length > 0 || phase?.case === "working" || asks;
  const follow = useChatFollow({ rows, shown: listShown, onNearStart: older.load });
  const panel = phase?.case === "panel" ? phase.value : undefined;
  const compose = useChatCompose({
    chat,
    snapshot,
    offline,
    agentName,
    question: answering.question,
    answering,
    panel: phase?.case === "unavailable" ? phase.value.panel : panel,
    draft,
    onDraftChange,
    pictures,
    keepSent,
    onSent() {
      setSettled(false);
      follow.afterSend();
    },
  });
  const takesWords = compose.takesPictures && state !== undefined;
  const picks = useChatPicks({
    value: takesWords ? compose.value : "",
    setValue: compose.setValue,
    searchFiles,
    chat,
    commandsOf: `${agentName}\n${folder ?? ""}`,
    onRun: compose.run,
  });

  const [focused, setFocused] = useState(false);
  // Shown only while they work (rule A6).
  const numbers = numberKeys !== undefined && !focused && compose.value === "";
  const onDigit = useEffectEvent((digit: number) => {
    const option = answering.question?.options[digit - 1];
    if (numbers && answering.ready && option) answering.choose(option);
  });
  const asked = request !== undefined;
  useEffect(
    () => (numberKeys && asked ? numberKeys((digit) => onDigit(digit)) : undefined),
    [numberKeys, asked],
  );

  const { behindKeyboard } = useChatBottomInset();
  const last = rows.at(-1);
  const files = last?.end?.files ?? [];
  const hasResult =
    newResult &&
    phase?.case === "idle" &&
    state?.mayType === true &&
    connection === "live" &&
    sent.length === 0 &&
    draft === "" &&
    !pictures?.items.length &&
    files.length > 0 &&
    decided?.row !== last?.id;
  const [heard, setHeard] = useState(verdict);
  if (verdict !== heard) {
    setHeard(verdict);
    if (verdict) decide(verdict === "change");
  }
  function decide(writes: boolean) {
    if (last) setDecided({ row: last.id, writes });
    setSettled(!writes);
  }

  function content(layout: ChatSurfaceLayout): ReactNode {
    if (phase?.case === "unavailable" && phase.value.panel)
      return (
        <WholePanel layout={layout}>
          <ChatPanelView
            whole
            panel={phase.value.panel}
            agentName={agentName}
            press={pressOf({ chat, state })}
            title="Shown as in the terminal"
            text={phase.value.text}
          />
        </WholePanel>
      );
    if (listShown) return list(layout);
    if (phase?.case === "unavailable") return <ChatPage layout={layout} text={phase.value.text} />;
    // Where only the status was watched before, the messages are still on their way.
    if (state && !state.older)
      return (
        <ChatPage
          layout={layout}
          title="What should we work on?"
          text={`${agentName} is ready${folder ? ` in ${folder}` : ""}.`}
          onIdea={state.mayType && draft === "" ? onDraftChange : undefined}
        />
      );
    if (connection === "ended")
      return <ChatPage layout={layout} text={`This device can no longer open ${computer}.`} />;
    return <ChatLoading layout={layout} />;
  }

  const bubble = ({ id, text, images }: ChatSent) => (
    <ChatYouBubble key={id} text={text} images={images} readPicture={readPicture} />
  );

  function list(layout: ChatSurfaceLayout): ReactNode {
    const clock = state?.clock ?? 0;
    const since = phase?.case === "working" ? phase.value.since : undefined;
    const began = sent.filter((message) => startsWork(message, since, clock));
    return (
      // Observe taps without taking the responder from links, buttons, or selectable text.
      <View className="flex-1" {...follow.messageTap}>
        <KeyboardChatScrollView
          {...follow.list}
          testID="chat-messages"
          contentContainerClassName={`${READING_COLUMN} grow justify-end gap-[20px] px-[28px] py-[18px]`}
          // The card floats over the list's end: its height, frame by frame as it grows, is room the list keeps below
          // the last row.
          extraContentPadding={layout.footerOverlap}
          offset={layout.keyboardOffset}
          // RN 0.81+ drops touches in the content inset (facebook/react-native#54123), which would leave the room
          // under the last row unscrollable while the keyboard is up.
          applyWorkaroundForContentInsetHitTestBug
          scrollEventThrottle={16}
          // iOS hands the keyboard to the finger as a drag crosses it. Let a row's controls receive the same tap that
          // dismisses the keyboard through the surrounding view.
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
          keyboardShouldPersistTaps="always"
        >
          {older.row}
          {rows.map((row, index) => {
            const before = rows[index - 1];
            const newDay =
              row.at > 0 && !(before && (before.at === 0 || sameDay(before.at, row.at)));
            return (
              <Fragment key={row.id}>
                {newDay && (
                  <Text className="self-center text-label text-fg-muted">
                    {dayLabel(row.at, now)}
                  </Text>
                )}
                <ChatRowView
                  row={row}
                  filesBelow={hasResult && row === last}
                  chat={chat}
                  readPicture={readPicture}
                  onOpenChanges={onOpenChanges}
                />
              </Fragment>
            );
          })}
          {began.map(bubble)}
          {phase?.case === "working" && <ChatWorkingLine working={phase.value} clock={clock} />}
          {status?.queued.map(({ id, text }) => (
            <View key={id} className="gap-[8px]">
              <ChatYouBubble text={text} images={[]} readPicture={readPicture} />
              <Text className="self-end text-body text-fg-muted">Waits for this turn to end</Text>
            </View>
          ))}
          {sent.filter((message) => !began.includes(message)).map(bubble)}
          {phase?.case === "unavailable" && (
            <Text className="text-body text-fg-muted">{phase.value.text}</Text>
          )}
        </KeyboardChatScrollView>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-surface-canvas">
      <ChatSurface
        footerKeyboardInset={behindKeyboard}
        footer={
          <ChatBottom
            state={state}
            connection={connection}
            computer={computer}
            offline={offline}
            agentName={agentName}
            request={request}
            answering={answering}
            numbers={numbers}
            panel={panel}
            answeredHere={answeredHere}
            compose={compose}
            picks={picks}
            pictures={pictures}
            onFieldFocus={setFocused}
            onHome={onHome}
            jump={follow.away ? { unread: follow.unread, onPress: follow.jump } : undefined}
            nextStep={settled && !request && !panel && <AfterAnswer next={next} onHome={onHome} />}
            result={
              hasResult && (
                <TurnResult
                  files={files}
                  onOpenChanges={onOpenChanges}
                  onChange={() => decide(true)}
                  onGood={() => decide(false)}
                />
              )
            }
            writes={decided?.writes === true}
            dictation={dictation}
            chat={chat}
            onOpenChanges={onOpenChanges}
          />
        }
      >
        {content}
      </ChatSurface>
    </View>
  );
}

function sameDay(one: number, other: number): boolean {
  return new Date(one).toDateString() === new Date(other).toDateString();
}

/** The request that waits for an answer; one this device has just answered is gone at once (rule A11). */
export function waitingRequest(
  status: ChatStatus | undefined,
  answeredHere: string | undefined,
): ChatRequest | undefined {
  const request = status?.phase.case === "asking" ? status.phase.value.request : undefined;
  return request?.id === answeredHere ? undefined : request;
}

/** The agent's screen in place of the messages: it ends where the card begins. */
function WholePanel({
  layout,
  children,
}: {
  readonly layout: ChatSurfaceLayout;
  readonly children: ReactNode;
}) {
  return (
    <View className={`${READING_COLUMN} flex-1 px-[16px] pt-[8px]`}>
      {children}
      <CardSpace layout={layout} />
    </View>
  );
}
