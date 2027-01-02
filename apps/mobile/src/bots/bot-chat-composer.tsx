// The bottom of a Bot's chat (IOSBotChat board, decision 0225): one card with what waits and the message field, as in
// the chat with an agent. What is written belongs to what is asked, and the field says so. Hold to talk writes into the
// field and never sends (decision 0053).
import {
  ARCHIVED_CONVERSATION_LINE,
  beforeItWaits,
  limitBeforeItWaits,
  MESSAGE_ACTIONS,
  type MessageWait,
} from "@sigo/bots/contract";
import {
  useBotReply,
  type BotActionTarget,
  type BotAsk,
  type LocalTaskCards,
  type WaitingMessagesView,
} from "@sigo/bots/headless";
import type { ReactNode, Ref } from "react";
import { Pressable, Text, View, type TextInputInstance } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";

import { formatRecordingElapsed, type useVoiceDictation } from "../dictation/voice-dictation.ts";
import { Wave } from "../dictation/wave.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { softTap } from "../ui/foundation/softTap.ts";
import { Icon } from "../ui/index.ts";
import { ChatBottomCard, JumpToLatest } from "../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatField, ChatFieldAttach } from "../ui/patterns/chat-thread/ChatField.tsx";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { botChatTop, type BotChatTopProps } from "./bot-chat-top.tsx";
import { BotPictureTray } from "./bot-picture-tray.tsx";
import { BotSight } from "./bot-sight.tsx";
import { EditingMessage, INSTEAD_OF_OLD } from "./bot-waiting-field.tsx";
import { keepingDevice } from "./keeping-device.ts";
import { picturesProblem, type BotPictures } from "./use-bot-pictures.ts";
import { useMicHold } from "./use-mic-hold.ts";

/** The page already ends above the safe area and the keyboard. */
const ROOM_BELOW = 8;

type Voice = ReturnType<typeof useVoiceDictation>;

export interface BotChatComposerProps {
  readonly botName: string | undefined;
  /** Absent while the chat loads: a draft can be written, and waits. */
  readonly top: Omit<BotChatTopProps, "ask" | "question"> | undefined;
  readonly asks: readonly BotAsk[];
  readonly tasks: Pick<LocalTaskCards, "answer" | "outcomeOf">;
  readonly inputRef: Ref<TextInputInstance>;
  /** What the field holds, and the messages that wait. */
  readonly waiting: WaitingMessagesView;
  /** Something waits already, and says itself for what. */
  readonly waits: boolean;
  /** What keeps the next message on this phone while the computer is away. */
  readonly waitsFor: MessageWait;
  readonly pictures: BotPictures;
  readonly target: BotActionTarget;
  /** Sends the words with the pictures, and empties the field when they go. */
  readonly onSend: (words: string) => void;
  readonly onReplyCard: (cardId: string, words: string) => void;
  /** Absent while there is no answer to stop. */
  readonly onStop: (() => void) | undefined;
  readonly stopping: boolean;
  readonly voice: Voice;
  /** The computer is online, and this phone shows the saved chat until it is connected. */
  readonly connecting: boolean;
  readonly problem: string | undefined;
  /** The conversation is archived, and the next message in it brings it back to the list. */
  readonly archived?: boolean | undefined;
  /** Says that the Bot forgot what is above, until the next message. */
  readonly freshNotice: string | null;
  readonly onJump: (() => void) | undefined;
  /** What an answer leads to, once nothing else waits here. */
  readonly after: ReactNode;
}

const NOTHING = () => undefined;

export function BotChatComposer({
  botName,
  top,
  asks,
  tasks,
  inputRef,
  waiting: messages,
  waits,
  waitsFor,
  pictures,
  target,
  onSend,
  onReplyCard,
  onStop,
  stopping,
  voice,
  connecting,
  problem,
  archived = false,
  freshNotice,
  onJump,
  after,
}: BotChatComposerProps) {
  const typing = useKeyboardState((keyboard) => keyboard.isVisible);
  const { draft, onDraftChange, editing } = messages;
  const words = draft.trim();
  // A message that is changed has the field to itself.
  const isFree = top !== undefined && top.block !== "quota" && !editing;
  const ask = isFree ? asks[0] : undefined;
  const result = isFree && !ask ? top.result : undefined;
  const question = ask || result || top?.proposal ? undefined : messages.question;
  const away = !top?.live || top.block === "quota" || top.block === "offline";
  // What is written while a result waits says what should change about it (decision 0279). That needs the computer, and a
  // message does not.
  const changesTo = result?.kind === "review" && result.open && !away ? result : undefined;
  const reply = useBotReply({
    ask,
    tasks,
    changesTo,
    onChangesTo: NOTHING,
    draft,
    onDraftChange,
    onSend,
    onReplyCard,
    onAnswerCard: top?.onAnswer ?? NOTHING,
  });
  const { answers, ticked } = reply;
  const proposing = ask?.from === "bot" && ask.card.kind === "new_bot" && !top?.proposal;
  // Words wait on this phone while the computer is away. An answer and a file need it. Without a model, or while the
  // Bot is paused, a message waits on the computer.
  const held = !editing && (!top || (away ? answers || pictures.some : top.busy));
  // A limit ends by itself, so it is a line and no card (0277).
  const limit = away ? undefined : limitBeforeItWaits(top?.modelReadiness);
  const limited = limit !== undefined && !waits && !editing && !answers ? limit : undefined;
  const recording = voice.phase === "recording";
  const { waiting } = pictures;
  const some = pictures.some && !answers && !editing;
  const written = words !== "" || some || ticked > 0;
  const stops = words === "" && !some && !answers && top?.live;
  /** A line above the card, which leaves no room for the light. */
  const noted =
    (connecting && top !== undefined) ||
    freshNotice !== null ||
    voice.notice !== null ||
    voice.phase === "transcribed";

  // Once something waits, the line under it says so. While the phone connects, nobody knows yet that it has to wait.
  const ahead =
    top &&
    away &&
    !connecting &&
    top.block !== "quota" &&
    !editing &&
    !answers &&
    (!waits || pictures.some)
      ? beforeItWaits(waitsFor, {
          computerName: top.environmentName,
          device: keepingDevice(),
          files: pictures.some,
        })
      : undefined;
  const upper = editing ? (
    <EditingMessage onClear={messages.stopEditing} />
  ) : (
    top &&
    botChatTop(
      { ...top, ask, result, question, ...(limit && { modelReadiness: undefined }) },
      reply,
      { typing, changing: changesTo !== undefined },
    )
  );

  function send() {
    voice.clearTranscribedHint();
    const how = { asked: question !== undefined, withFiles: pictures.some };
    if (!answers && messages.take(words, how)) return softTap();
    // A message leaves the field by itself: its words wait there for its pictures.
    if (answers) onDraftChange("");
    reply.send(words);
  }

  return (
    <ChatBottomCard
      padding={ROOM_BELOW}
      jump={onJump && <JumpToLatest onPress={onJump} />}
      over={
        <>
          {!typing && after}
          {connecting && top && (
            <Line testID="bot-chat-connecting">{`Connecting to ${top.environmentName}\u2026`}</Line>
          )}
          {freshNotice !== null && <Line testID="bot-chat-fresh-notice">{freshNotice}</Line>}
          {voice.notice !== null && <Line testID="bot-voice-notice">{voice.notice}</Line>}
          {voice.phase === "transcribed" && (
            <Line testID="bot-voice-transcribed-hint">Read it once more before you send it.</Line>
          )}
        </>
      }
      light={(ask !== undefined || (result !== undefined && !(changesTo && typing))) && !noted}
      upper={upper}
      upperId={
        editing
          ? "editing"
          : (ask?.key ?? result?.key ?? (question && "question") ?? (upper ? "state" : undefined))
      }
      problem={problem}
    >
      {/* There is no button that brings it back first (decision 0238). */}
      {archived && (
        <Text testID="bot-chat-archived" className="px-[18px] pt-[14px] text-body text-fg-muted">
          {ARCHIVED_CONVERSATION_LINE}
        </Text>
      )}
      {ahead !== undefined && (
        <Text
          testID="bot-chat-ahead"
          accessibilityLiveRegion="polite"
          className="px-[18px] pt-[14px] text-body text-fg-muted"
        >
          {ahead}
        </Text>
      )}
      {limited !== undefined && (
        <View className="flex-row flex-wrap items-center px-[18px] pt-[14px]">
          <Text
            testID="bot-chat-limit"
            accessibilityLiveRegion="polite"
            className="text-body text-fg-muted"
          >
            {limited}
          </Text>
          <Pressable
            accessibilityRole="button"
            testID="bot-chat-other-model"
            onPress={top?.onOpenModel}
            className="min-h-12 justify-center active:opacity-70"
          >
            <Text className="text-body text-fg">{MESSAGE_ACTIONS.use_another_model}</Text>
          </Pressable>
        </View>
      )}
      <ChatField
        inputRef={inputRef}
        value={draft}
        onChangeText={(text) => {
          onDraftChange(text);
          if (text === "") voice.clearTranscribedHint();
        }}
        placeholder={
          proposing || (changesTo && !typing)
            ? "Or say what to change"
            : (reply.placeholder ??
              (question && INSTEAD_OF_OLD) ??
              (botName ? `Message ${botName}` : "Message"))
        }
        ticked={ticked}
        // What was written stays while it cannot be sent.
        canSend={!held && !waiting && written}
        onSend={send}
        onStop={stops && !stopping ? onStop : undefined}
        waiting={stops && stopping ? "Stopping" : undefined}
        locked={waiting}
        leading={top && !editing && <ChatFieldAttach files onAdd={pictures.add} />}
        beforeSend={
          voice.available ? <HoldToTalk voice={voice} disabled={!top || waiting} /> : undefined
        }
        hidesSend={voice.available && !written}
        pictures={
          <>
            {top && !editing && (
              <BotPictureTray
                items={pictures.items}
                live={top.live}
                waiting={waiting}
                problem={picturesProblem(pictures, answers)}
                sight={
                  <BotSight
                    place="field"
                    target={target}
                    botId={top.bot.id}
                    botName={top.bot.name}
                    live={top.live}
                    onChangeModel={top.onOpenModel}
                  />
                }
                onRemove={pictures.remove}
                onRetry={pictures.retry}
              />
            )}
            {recording && <Recording voice={voice} />}
          </>
        }
      />
      {pictures.sheet}
    </ChatBottomCard>
  );
}

function Line({ testID, children }: { readonly testID: string; readonly children: ReactNode }) {
  return (
    <Text
      testID={testID}
      accessibilityLiveRegion="polite"
      className="px-[16px] text-body text-fg-muted"
    >
      {children}
    </Text>
  );
}

function HoldToTalk({ voice, disabled }: { readonly voice: Voice; readonly disabled: boolean }) {
  const colors = useThemeColors();
  const hold = useMicHold(voice);
  const { field: size } = useChatLook();
  const recording = voice.phase === "recording";
  return (
    <Pressable
      testID="bot-chat-mic"
      accessibilityRole="button"
      accessibilityLabel="Hold to talk"
      accessibilityState={{ busy: recording, disabled }}
      disabled={disabled}
      onPressIn={hold.onMicPressIn}
      onResponderMove={hold.onMicMove}
      onPressOut={hold.onMicPressOut}
      className="items-center justify-center active:opacity-70"
      style={{ width: size, height: size }}
    >
      <Icon
        accessible={false}
        name={recording ? "mic" : "mic-outline"}
        size={22}
        color={recording ? colors.accent : colors.fgMuted}
      />
    </Pressable>
  );
}

/** What is heard while the finger is down, above the field. */
function Recording({ voice }: { readonly voice: Voice }) {
  const { canceling } = voice;
  return (
    <View
      testID="bot-voice-waveform"
      accessibilityLiveRegion="polite"
      className="gap-1.5 px-[18px] pt-[14px]"
    >
      <View className="h-7 flex-row items-center gap-[3px]">
        <Wave tone={canceling ? "bg-danger" : "bg-accent"} />
        <Text className="flex-1 text-right text-body tabular-nums text-fg-muted">
          {formatRecordingElapsed(voice.elapsedSeconds)}
        </Text>
      </View>
      <Text testID="bot-voice-recording-hint" className="text-body text-fg-muted">
        {canceling ? "Let go to drop it" : "Let go to write it down. Slide up to drop it."}
      </Text>
    </View>
  );
}
