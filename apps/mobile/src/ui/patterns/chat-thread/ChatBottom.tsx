// Everything at the bottom of a chat (IOSChat, decisions 0199 and 0234): one card with what is asked now, or what goes
// on, or what is wrong, and the message field. What an answer leads to stands above it; the result of a turn takes the
// place of the field until the person decides.
import type { ChatConnection, ChatState } from "@sigo/conversations/client";
import type { ChatAnswered, ChatPanel, ChatRequest } from "@sigo/daemon-protocol";
import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AnsweredRequest, RequestCard } from "../request-card/RequestCard.tsx";
import type { ChatAnswering } from "../request-card/useChatAnswer.ts";
import {
  ChatBottomCard,
  FoldedQuestion,
  JumpToLatest,
  KEYBOARD_GAP,
  useChatBottomInset,
} from "./ChatBottomCard.tsx";
import { ChatCommandPicker } from "./ChatCommandPicker.tsx";
import { ChatField, ChatFieldAttach, ChatFieldMic } from "./ChatField.tsx";
import { ChatNote } from "./ChatNote.tsx";
import { ChatPanelView } from "./ChatPanelView.tsx";
import { ChatPicker } from "./ChatPicker.tsx";
import { ChatPictures } from "./ChatPictures.tsx";
import type { ChatOpening } from "./ChatSteps.tsx";
import { ChatWork } from "./ChatWork.tsx";
import { useAfter } from "./useAfter.ts";
import type { ChatCompose, ChatPictureDraft } from "./useChatCompose.ts";
import type { useChatPicks } from "./useChatPicks.ts";

/** What the commands leave free over them: the page's header, and the space around them. */
const OVER_COMMANDS = 56 + 8 + 10;
/** How long the way to a computer may take before Chat says that it still waits. */
const LONG_WAIT_MS = 8000;
/** How long an answer from another device stays on the card (rule A13). */
const ANSWERED_MS = 60_000;

/** A question with more options than this scrolls them, so a hairline ends the list. */
const FITTING_OPTIONS = 4;

/** Speech into the message field: one tap starts it and the next one ends it. It never sends. */
export interface ChatDictation {
  readonly recording: boolean;
  /** What is heard so far, or what it waits for. */
  readonly words: string;
  /** Why it did not start. */
  readonly problem: string;
  readonly onToggle: () => void;
}

/** The height between the page's header and the card, `card` high. */
function useRoomOverCard(card: number): number {
  const { height } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  const { padding } = useChatBottomInset();
  const keyboard = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  return height - top - OVER_COMMANDS - card - (keyboard ? KEYBOARD_GAP + keyboard : padding);
}

export interface ChatBottomProps extends ChatOpening {
  readonly state: ChatState | undefined;
  readonly connection: ChatConnection;
  /** The computer's name, and whether the account says that it is offline. */
  readonly computer: string;
  readonly offline: boolean;
  readonly agentName: string;
  readonly request: ChatRequest | undefined;
  readonly answering: ChatAnswering;
  /** A keyboard is attached and chooses with its number keys. */
  readonly numbers: boolean;
  /** The agent's own screen on the card; it is not here while it takes the place of the messages. */
  readonly panel: ChatPanel | undefined;
  /** This device answered it, so the card does not say that somebody did. */
  readonly answeredHere: string | undefined;
  readonly compose: ChatCompose;
  readonly picks: ReturnType<typeof useChatPicks>;
  readonly pictures: ChatPictureDraft | undefined;
  readonly onFieldFocus: (focused: boolean) => void;
  readonly onHome: (() => void) | undefined;
  /** The way back to the end, and what a finished turn or an answer leads to. */
  readonly jump: { readonly unread: number; readonly onPress: () => void } | undefined;
  readonly nextStep: ReactNode;
  /** What the last turn did, in place of the message field. */
  readonly result: ReactNode;
  /** The field came back to be written in. */
  readonly writes: boolean;
  /** Left out where this device cannot dictate. */
  readonly dictation: ChatDictation | undefined;
}

export function ChatBottom(props: ChatBottomProps) {
  const { state, compose, picks, pictures, jump, onFieldFocus, panel, writes } = props;
  const typing = useKeyboardState((keyboard) => keyboard.isVisible);
  const { padding } = useChatBottomInset();
  const [cardHeight, setCardHeight] = useState(0);
  const room = useRoomOverCard(cardHeight);
  const { part: upper, id: upperId, waits = false, divider } = useUpperPart(props, typing);
  const result = !upper && !typing && props.result;
  const picking = picks.files.length > 0 || picks.commands !== undefined;
  const nextStep = !typing && !result && props.nextStep;
  // The Bot's own screen takes what is typed letter by letter, and a picture waits for Send.
  const speech = panel || pictures?.items.length ? undefined : props.dictation;
  const recording = speech?.recording === true;
  const field = state ? state.mayType && hasField(state) : takesMessages(props.connection);
  if (!field && !upper) return <View style={{ height: padding }} />;
  return (
    <ChatBottomCard
      jump={jump && <JumpToLatest {...jump} />}
      over={
        <>
          {nextStep}
          {picks.files.length > 0 && <ChatPicker picks={picks.files} />}
          {picks.commands && <ChatCommandPicker menu={picks.commands} room={room} />}
        </>
      }
      light={waits && !picking && !nextStep}
      upper={upper ?? (result || null)}
      upperId={upperId ?? (result ? "result" : undefined)}
      divider={divider}
      problem={compose.problem || speech?.problem}
      onLayout={(event) => setCardHeight(event.nativeEvent.layout.height)}
    >
      {field && !result && (
        <ChatField
          value={compose.value}
          onChangeText={(text) => {
            // Who starts to write is done with speaking.
            if (recording) speech?.onToggle();
            compose.setValue(text);
          }}
          autoFocus={writes}
          selection={picks.selection}
          onSelectionChange={({ nativeEvent }) => picks.onSelection(nativeEvent.selection.end)}
          onFocusChange={onFieldFocus}
          placeholder={compose.placeholder}
          example={recording ? speech?.words : compose.example}
          whenEmpty={speech && <ChatFieldMic recording={recording} onPress={speech.onToggle} />}
          onSend={compose.submit}
          ticked={compose.ticked}
          onStop={compose.stop}
          canSend={compose.canSend}
          waiting={compose.waiting}
          secret={panel?.secret}
          leading={
            pictures && compose.takesPictures ? <ChatFieldAttach onAdd={pictures.add} /> : undefined
          }
          pictures={
            pictures && compose.takesPictures && pictures.items.length > 0 ? (
              <ChatPictures pictures={pictures.items} onRemove={pictures.remove} />
            ) : undefined
          }
        />
      )}
    </ChatBottomCard>
  );
}

/** Whether there is an agent to write to: always, unless the terminal has none and shows nothing of its own. */
function hasField({ status: { phase } }: ChatState): boolean {
  return phase.case !== "unavailable" || phase.value.panel !== undefined;
}

function takesMessages(connection: ChatConnection): boolean {
  return connection !== "ended";
}

interface UpperPart {
  readonly part: ReactNode;
  /** What it is about. A question folded to one line while the person writes is still the same one. */
  readonly id?: string;
  /** The person has to answer here, so the light is over the card. */
  readonly waits?: boolean;
  readonly divider?: boolean;
}

const note = (id: string, part: ReactNode): UpperPart => ({ id, part });

/** What stands over the message field: one thing, the one that needs the person first. */
function useUpperPart(props: ChatBottomProps, typing: boolean): UpperPart {
  const { state, connection, computer, offline, agentName, request, answering, panel } = props;
  const { compose, chat, onHome, onOpenChanges, answeredHere, numbers } = props;
  const { height, fontScale } = useWindowDimensions();
  const waitsLong = useAfter(LONG_WAIT_MS, connection === "waiting" ? "waiting" : undefined);
  const answered = useRecentAnswer(state, answeredHere);
  const { unsent } = compose;

  if (unsent)
    return note(
      "unsent",
      <ChatNote
        title="The terminal has text that was not sent"
        text={`\u201c${unsent.text}\u201d`}
        buttons={[
          { label: "Send mine instead", primary: true, onPress: unsent.replace },
          { label: "Edit that text", onPress: unsent.edit },
        ]}
      />,
    );
  if (offline && connection !== "live")
    return note(
      "offline",
      <ChatNote
        title={`${computer} is offline`}
        text="Its agents keep running. Your message stays here until you can send it."
      />,
    );
  if (connection === "failed")
    return note(
      "failed",
      <ChatNote
        title="This conversation did not load"
        text=""
        buttons={chat && [{ label: "Try again", onPress: chat.retry }]}
      />,
    );
  if (waitsLong)
    return note(
      "slow",
      <ChatNote
        title={`Still waiting for ${computer}`}
        text="It may be asleep or have a weak connection. The chat opens as soon as it replies."
        buttons={onHome && [{ label: "Back to Terminals", onPress: onHome }]}
      />,
    );
  if (request) {
    const { question } = answering;
    if (typing && question)
      return { id: request.id, part: <FoldedQuestion text={question.text} />, waits: true };
    const count = question?.options.length ?? 0;
    return {
      id: request.id,
      part:
        fontScale > 1.5 ? (
          // With text this large the question alone can fill the screen, so all of it scrolls.
          <ScrollView
            testID="chat-large-question"
            style={{ maxHeight: height / 2 }}
            keyboardShouldPersistTaps="always"
            alwaysBounceVertical={false}
          >
            <RequestCard
              request={request}
              answering={answering}
              numbers={numbers}
              scrolls={false}
            />
          </ScrollView>
        ) : (
          <RequestCard request={request} answering={answering} numbers={numbers} />
        ),
      waits: true,
      // The blocks of a few options part it from the field without a line.
      divider: question?.several === true || count === 0 || count > FITTING_OPTIONS,
    };
  }
  if (panel)
    return {
      id: panel.id,
      part: <ChatPanelView panel={panel} agentName={agentName} press={pressOf(props)} />,
      waits: panel.secret,
    };
  if (answered)
    return { id: "answered", part: <AnsweredRequest answered={answered} />, divider: false };
  if (typing || !state) return { part: null };
  const { tasks, background } = state.status;
  if (!tasks && !background) return { part: null };
  return note(
    "work",
    <ChatWork
      tasks={tasks}
      background={background}
      clock={state.clock}
      chat={chat}
      onOpenChanges={onOpenChanges}
    />,
  );
}

export function pressOf({ chat, state }: Pick<ChatBottomProps, "chat" | "state">) {
  return chat && state?.mayType ? chat.press.bind(chat) : undefined;
}

/** The last answer, for a moment, when it came from another device. */
function useRecentAnswer(
  state: ChatState | undefined,
  answeredHere: string | undefined,
): ChatAnswered | undefined {
  const answered = state?.status.answered;
  const clock = state?.clock ?? 0;
  const [recent, setRecent] = useState<string>();
  const id = answered?.requestId;
  const at = answered?.at ?? 0;
  useEffect(() => {
    if (id === undefined) return undefined;
    const left = at + ANSWERED_MS - (Date.now() + clock);
    if (left <= 0) return undefined;
    const show = setTimeout(() => setRecent(id), 0);
    const hide = setTimeout(() => setRecent(undefined), left);
    return () => {
      clearTimeout(show);
      clearTimeout(hide);
    };
  }, [id, at, clock]);
  return id !== undefined && id === recent && id !== answeredHere ? answered : undefined;
}
