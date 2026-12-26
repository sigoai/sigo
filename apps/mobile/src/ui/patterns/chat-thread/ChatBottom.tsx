// Everything at the bottom of a chat (IOSChat, decision 0199): one card with what is asked now, or what goes on, or
// what is wrong, a hairline, and the message field. What a finished turn or an answer leads to stands above it.
import type { ChatConnection, ChatState } from "@sigo/conversations/client";
import type { ChatAnswered, ChatPanel, ChatRequest } from "@sigo/daemon-protocol";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { KeyboardController, useKeyboardState } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useElevations } from "../../../platform/theme/elevation.ts";
import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { AnsweredRequest, RequestCard } from "../request-card/RequestCard.tsx";
import type { ChatAnswering } from "../request-card/useChatAnswer.ts";
import { ChatCommandPicker } from "./ChatCommandPicker.tsx";
import { ChatField, ChatFieldAttach } from "./ChatField.tsx";
import { ChatNote } from "./ChatNote.tsx";
import { ChatPanelView } from "./ChatPanelView.tsx";
import { ChatPicker } from "./ChatPicker.tsx";
import { ChatPictures } from "./ChatPictures.tsx";
import type { ChatOpening } from "./ChatSteps.tsx";
import { ChatWork } from "./ChatWork.tsx";
import { useAfter } from "./useAfter.ts";
import type { ChatCompose, ChatPictureDraft } from "./useChatCompose.ts";
import { useChatLook } from "./useChatLook.ts";
import type { useChatPicks } from "./useChatPicks.ts";

const JUMP_IN = FadeIn.duration(motionDurations.jumpToLatest);
const JUMP_OUT = FadeOut.duration(motionDurations.jumpToLatest);
/** Space between the card and an open keyboard. */
const KEYBOARD_GAP = 8;
/** What the commands leave free over them: the page's header, and the space around them. */
const OVER_COMMANDS = 56 + 8 + 10;
/** How long the way to a computer may take before Chat says that it still waits. */
const LONG_WAIT_MS = 8000;
/** How long an answer from another device stays on the card (rule A13). */
const ANSWERED_MS = 60_000;

/** The room under the card, and the part of it that goes behind an open keyboard. */
export function useChatBottomInset() {
  const padding = Math.max(useSafeAreaInsets().bottom, 12);
  return { padding, behindKeyboard: padding - KEYBOARD_GAP };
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
}

export function ChatBottom(props: ChatBottomProps) {
  const { state, compose, picks, pictures, jump, nextStep, onFieldFocus } = props;
  const typing = useKeyboardState((keyboard) => keyboard.isVisible);
  const { padding } = useChatBottomInset();
  const [cardHeight, setCardHeight] = useState(0);
  const room = useRoomOverCard(cardHeight);
  const { bottomCard } = useChatLook();
  const { overlay } = useElevations();
  const ios = useMobilePlatform() === "ios";
  const upper = useUpperPart(props, typing);
  const field = state ? state.mayType && hasField(state) : takesMessages(props.connection);
  if (!field && !upper) return <View style={{ height: padding }} />;
  return (
    <View className="bg-surface-grouped">
      {jump && <JumpToLatest {...jump} />}
      <View
        className="w-full max-w-[744px] gap-[10px] self-center px-[16px] pt-[8px]"
        style={{ paddingBottom: padding }}
      >
        {!typing && nextStep}
        {picks.files.length > 0 && <ChatPicker picks={picks.files} />}
        {picks.commands && <ChatCommandPicker menu={picks.commands} room={room} />}
        <View
          testID="chat-card"
          onLayout={(event) => setCardHeight(event.nativeEvent.layout.height)}
          className={`bg-surface-card ${bottomCard} ${ios ? "border-[0.5px] border-line-glass" : ""}`}
          style={ios ? { boxShadow: overlay } : undefined}
        >
          {upper}
          {upper && field && <View className="mx-[18px] h-[0.5px] bg-line-hair" />}
          {compose.problem !== "" && (
            <Text
              accessibilityLiveRegion="polite"
              testID="chat-problem"
              className="px-[18px] pt-[12px] text-body text-danger"
            >
              {compose.problem}
            </Text>
          )}
          {field && (
            <ChatField
              value={compose.value}
              onChangeText={compose.setValue}
              selection={picks.selection}
              onSelectionChange={({ nativeEvent }) => picks.onSelection(nativeEvent.selection.end)}
              onFocusChange={onFieldFocus}
              placeholder={compose.placeholder}
              example={compose.example}
              onSend={compose.submit}
              ticked={compose.ticked}
              onStop={compose.stop}
              canSend={compose.canSend}
              waiting={compose.waiting}
              secret={props.panel?.secret}
              leading={
                pictures && compose.takesPictures ? (
                  <ChatFieldAttach onPress={pictures.add} />
                ) : undefined
              }
              pictures={
                pictures && compose.takesPictures && pictures.items.length > 0 ? (
                  <ChatPictures pictures={pictures.items} onRemove={pictures.remove} />
                ) : undefined
              }
            />
          )}
        </View>
      </View>
    </View>
  );
}

/** Whether there is an agent to write to: always, unless the terminal has none and shows nothing of its own. */
function hasField({ status: { phase } }: ChatState): boolean {
  return phase.case !== "unavailable" || phase.value.panel !== undefined;
}

function takesMessages(connection: ChatConnection): boolean {
  return connection !== "ended" && connection !== "unsupported";
}

/** What stands above the hairline: one thing, the one that needs the person first. */
function useUpperPart(props: ChatBottomProps, typing: boolean): ReactNode {
  const { state, connection, computer, offline, agentName, request, answering, panel } = props;
  const { compose, chat, onHome, onOpenChanges, answeredHere, numbers } = props;
  const waitsLong = useAfter(LONG_WAIT_MS, connection === "waiting" ? "waiting" : undefined);
  const answered = useRecentAnswer(state, answeredHere);
  const { unsent } = compose;

  if (unsent)
    return (
      <ChatNote
        title="The terminal has text that was not sent"
        text={`\u201c${unsent.text}\u201d`}
        buttons={[
          { label: "Send mine instead", primary: true, onPress: unsent.replace },
          { label: "Edit that text", onPress: unsent.edit },
        ]}
      />
    );
  if (offline && connection !== "live")
    return (
      <ChatNote
        title={`${computer} is offline`}
        text="Its agents keep running. Your message stays here until you can send it."
      />
    );
  if (connection === "failed")
    return (
      <ChatNote
        title="This conversation did not load"
        text=""
        buttons={chat && [{ label: "Try again", onPress: chat.retry }]}
      />
    );
  if (waitsLong)
    return (
      <ChatNote
        title={`Still waiting for ${computer}`}
        text="It may be asleep or have a weak connection. The chat opens as soon as it replies."
        buttons={onHome && [{ label: "Back to Home", onPress: onHome }]}
      />
    );
  if (request)
    return typing && answering.question ? (
      <FoldedQuestion text={answering.question.text} />
    ) : (
      <RequestCard request={request} answering={answering} numbers={numbers} />
    );
  if (panel) return <ChatPanelView panel={panel} agentName={agentName} press={pressOf(props)} />;
  if (answered) return <AnsweredRequest answered={answered} />;
  if (typing || !state) return null;
  const { tasks, background } = state.status;
  if (!tasks && !background) return null;
  return (
    <ChatWork
      tasks={tasks}
      background={background}
      clock={state.clock}
      chat={chat}
      onOpenChanges={onOpenChanges}
    />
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

/** While the person types, the question stays, whole; its options come back with the keyboard down. */
function FoldedQuestion({ text }: { readonly text: string }) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  return (
    <Pressable
      testID="chat-folded-question"
      accessibilityRole="button"
      accessibilityLabel={`${text}. Show the options`}
      accessibilityState={{ expanded: false }}
      onPress={() => void KeyboardController.dismiss()}
      className="min-h-[50px] flex-row items-center gap-[12px] py-[14px] pl-[18px] pr-[16px] active:opacity-70"
    >
      <Text className={`flex-1 text-callout text-fg ${strong}`}>{text}</Text>
      <Icon accessible={false} name="chevron-up" size={14} color={colors.fgSubtle} />
    </Pressable>
  );
}

function JumpToLatest({
  unread,
  onPress,
}: {
  readonly unread: number;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const { overlay } = useElevations();
  const { strong } = useChatLook();
  const words = unread === 1 ? "1 new message" : unread > 1 ? `${unread} new messages` : "";
  return (
    <Animated.View
      entering={JUMP_IN}
      exiting={JUMP_OUT}
      pointerEvents="box-none"
      className="absolute inset-x-0 -top-[52px] items-center"
    >
      <Pressable
        testID="chat-jump"
        accessibilityRole="button"
        accessibilityLabel={words || "Jump to latest"}
        onPress={onPress}
        className={`h-[44px] flex-row items-center justify-center gap-[8px] rounded-full bg-surface-modal active:opacity-70 ${words === "" ? "w-[44px]" : "px-[18px]"}`}
        style={{ boxShadow: overlay }}
      >
        {words !== "" && <Text className={`text-body text-fg ${strong}`}>{words}</Text>}
        <Icon accessible={false} name="arrow-down" size={14} color={colors.fg} />
      </Pressable>
    </Animated.View>
  );
}
