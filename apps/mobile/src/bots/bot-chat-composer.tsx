// The bottom of a Bot's chat (IOSBotChat board, decision 0225): one card with what waits and the message field, as in
// the chat with an agent. What is written belongs to what is asked, and the field says so. Hold to talk writes into the
// field and never sends (decision 0053).
import { ARCHIVED_CONVERSATION_LINE } from "@sigo/bots/contract";
import {
  useBotReply,
  type BotActionTarget,
  type BotAsk,
  type LocalTaskCard,
  type LocalTaskCards,
} from "@sigo/bots/headless";
import type { ReactNode, Ref } from "react";
import { Pressable, Text, View, type TextInputInstance } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";

import { formatRecordingElapsed, type useVoiceDictation } from "../dictation/voice-dictation.ts";
import { Wave } from "../dictation/wave.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon } from "../ui/index.ts";
import { ChatBottomCard, JumpToLatest } from "../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatField, ChatFieldAttach } from "../ui/patterns/chat-thread/ChatField.tsx";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { botChatTop, type BotChatTopProps } from "./bot-chat-top.tsx";
import { BotPictureTray } from "./bot-picture-tray.tsx";
import { BotSight } from "./bot-sight.tsx";
import { picturesProblem, type BotPictures } from "./use-bot-pictures.ts";
import { useMicHold } from "./use-mic-hold.ts";

/** The page already ends above the safe area and the keyboard. */
const ROOM_BELOW = 8;

type Voice = ReturnType<typeof useVoiceDictation>;

export interface BotChatComposerProps {
  readonly botName: string | undefined;
  /** Absent while the chat loads: a draft can be written, and waits. */
  readonly top: Omit<BotChatTopProps, "ask"> | undefined;
  readonly asks: readonly BotAsk[];
  readonly tasks: Pick<LocalTaskCards, "answer" | "outcomeOf">;
  readonly inputRef: Ref<TextInputInstance>;
  readonly draft: string;
  readonly onDraftChange: (text: string) => void;
  readonly pictures: BotPictures;
  readonly target: BotActionTarget;
  /** The result whose `Request changes…` was pressed: the next words are for it. */
  readonly changesTo: LocalTaskCard | undefined;
  readonly onChangesTo: (card: LocalTaskCard | undefined) => void;
  /** Sends the words with the pictures, and empties the field when they go. */
  readonly onSend: (words: string) => void;
  readonly onReplyCard: (cardId: string, words: string) => void;
  readonly sending: boolean;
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

const NO_ANSWER = () => undefined;

export function BotChatComposer({
  botName,
  top,
  asks,
  tasks,
  inputRef,
  draft,
  onDraftChange,
  pictures,
  target,
  changesTo,
  onChangesTo,
  onSend,
  onReplyCard,
  sending,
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
  const words = draft.trim();
  const ask = !top || top.block === "quota" || changesTo ? undefined : asks[0];
  const reply = useBotReply({
    ask,
    tasks,
    changesTo,
    onChangesTo,
    draft,
    onDraftChange,
    onSend,
    onReplyCard,
    onAnswerCard: top?.onAnswer ?? NO_ANSWER,
  });
  const { answers, ticked } = reply;
  const proposing = ask?.from === "bot" && ask.card.kind === "new_bot" && !top?.proposal;
  const away = !top?.live || top.block === "quota" || top.block === "offline";
  // An answer needs no model of the Bot; a message does.
  const held =
    away ||
    sending ||
    top.busy ||
    (!answers &&
      (top.block === "paused" ||
        (top.modelReadiness !== undefined && top.modelReadiness.state !== "ready")));
  const recording = voice.phase === "recording";
  const { waiting } = pictures;
  const some = pictures.some && !answers;
  const written = words !== "" || some || ticked > 0;
  const stops = words === "" && !some && !answers && top?.live;
  /** A line above the card, which leaves no room for the light. */
  const noted =
    (connecting && top !== undefined) ||
    freshNotice !== null ||
    voice.notice !== null ||
    voice.phase === "transcribed";

  function send() {
    voice.clearTranscribedHint();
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
      light={ask !== undefined && !noted}
      upper={
        changesTo ? (
          <ChangesTo title={changesTo.task.title} onClear={() => onChangesTo(undefined)} />
        ) : (
          top && botChatTop({ ...top, ask }, reply, typing)
        )
      }
      problem={problem}
    >
      {/* There is no button that brings it back first (decision 0238). */}
      {archived && (
        <Text testID="bot-chat-archived" className="px-[18px] pt-[14px] text-body text-fg-muted">
          {ARCHIVED_CONVERSATION_LINE}
        </Text>
      )}
      <ChatField
        inputRef={inputRef}
        value={draft}
        onChangeText={(text) => {
          onDraftChange(text);
          if (text === "") voice.clearTranscribedHint();
        }}
        placeholder={
          proposing
            ? "Or say what to change"
            : (reply.placeholder ?? (botName ? `Message ${botName}` : "Message"))
        }
        ticked={ticked}
        // What was written stays while it cannot be sent.
        canSend={!held && !waiting && written}
        onSend={send}
        onStop={stops && !stopping ? onStop : undefined}
        waiting={stops && stopping ? "Stopping" : undefined}
        locked={waiting}
        leading={top && <ChatFieldAttach label="Add a picture or file" onPress={pictures.add} />}
        beforeSend={
          voice.available ? <HoldToTalk voice={voice} disabled={away || waiting} /> : undefined
        }
        hidesSend={voice.available && !written}
        pictures={
          <>
            {top && (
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

/** The next words say what should change about this result. */
function ChangesTo({ title, onClear }: { readonly title: string; readonly onClear: () => void }) {
  const colors = useThemeColors();
  return (
    <View testID="bot-chat-changes-to" className="min-h-[50px] flex-row items-center pl-[18px]">
      <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
        {`Changes to ${title}`}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Do not request changes"
        testID="bot-chat-changes-clear"
        onPress={onClear}
        className="size-[50px] items-center justify-center active:opacity-70"
      >
        <Icon accessible={false} name="close" size={16} color={colors.fgMuted} />
      </Pressable>
    </View>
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
