import type { BotRuntimeTarget } from "@sigo/bots/contract";
// Bot chat composer: message input, hold-to-dictate controls, quota lock card, and offline strip (Decision 0054).
import type { BotConversationViewState } from "@sigo/bots/headless";
import type { CliSubscriptionKind } from "@sigo/model-access/contract";
import type { Ref } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import type { GestureResponderEvent, TextInputInstance } from "react-native";

import { formatRecordingElapsed, type useVoiceDictation } from "../dictation/voice-dictation.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon } from "../ui/index.ts";
import { botChatStyles as styles } from "./bot-chat-styles.ts";
import { BotModelFixCard } from "./bot-model-fix-card.tsx";

const WAVE_BARS = [
  { id: "w0", height: 8 },
  { id: "w1", height: 14 },
  { id: "w2", height: 22 },
  { id: "w3", height: 12 },
  { id: "w4", height: 26 },
  { id: "w5", height: 18 },
  { id: "w6", height: 10 },
  { id: "w7", height: 20 },
  { id: "w8", height: 28 },
  { id: "w9", height: 16 },
  { id: "w10", height: 9 },
  { id: "w11", height: 24 },
  { id: "w12", height: 14 },
  { id: "w13", height: 20 },
] as const;

export interface BotChatComposerInput {
  readonly draft: string;
  readonly onDraftChange: (text: string) => void;
  readonly botName: string | undefined;
  /** A draft can be written before the chat is connected; it is not sent by itself. */
  readonly editable: boolean;
  readonly canSend: boolean;
  readonly showStop: boolean;
  readonly stopping: boolean;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly voice: ReturnType<typeof useVoiceDictation>;
  readonly onMicPressIn: (event: GestureResponderEvent) => void;
  readonly onMicMove: (event: GestureResponderEvent) => void;
  readonly onMicPressOut: () => void;
  readonly stopNotice: string | null;
}

export interface BotChatComposerEnvironment {
  readonly quotaExhausted: boolean;
  readonly resetTimeLabel: string | undefined;
  readonly botName: string | undefined;
  readonly onViewPlans: (() => void) | undefined;
  readonly onMoveBackToLocal: (() => void) | undefined;
  readonly localOffline: boolean;
  /** The computer is online, and this phone shows the saved chat until it is connected. */
  readonly connecting: boolean;
  readonly queuedEvents: number;
  readonly environmentName: string;
  readonly onMoveToCloud: (() => void) | undefined;
}

export interface BotChatComposerModel {
  readonly readiness: BotConversationViewState["modelReadiness"];
  readonly botName: string | undefined;
  readonly runtime: BotRuntimeTarget;
  readonly onOpenModelSettings: () => void;
  readonly onSignIn: (codingPlan: CliSubscriptionKind) => void;
  readonly signingIn: boolean;
}

export function BotChatComposer({
  inputRef,
  input,
  environment,
  model,
}: {
  readonly inputRef: Ref<TextInputInstance>;
  readonly input: BotChatComposerInput;
  readonly environment: BotChatComposerEnvironment;
  readonly model: BotChatComposerModel;
}) {
  const colors = useThemeColors();
  const { voice } = input;
  return (
    <View className="gap-1.5 px-3 pb-4 pt-2" testID="bot-chat-composer">
      {input.stopNotice !== null && (
        <Callout tone="warning" alert testID="bot-chat-stop-notice">
          {input.stopNotice}
        </Callout>
      )}
      {environment.quotaExhausted ? (
        <View
          testID="bot-chat-quota-lock-card"
          className="gap-3 rounded-card border border-line-hair bg-surface-card p-4"
        >
          <View className="gap-1">
            <Text className="text-body font-semibold text-fg">
              {`Today's cloud computer time is used up; ${environment.botName ?? "Bot"} paused`}
            </Text>
            <Text className="text-label text-fg-muted">
              {`New events are queued${environment.resetTimeLabel ? ` and resume at ${environment.resetTimeLabel}` : " and resume tomorrow"}. History, tasks, delivery evidence and terminals stay viewable.`}
            </Text>
          </View>
          {(environment.onViewPlans || environment.onMoveBackToLocal) && (
            <View className="flex-row justify-end gap-2">
              {environment.onViewPlans && (
                <Button
                  size="small"
                  variant="secondary"
                  testID="bot-chat-view-plans"
                  onPress={environment.onViewPlans}
                >
                  View plans
                </Button>
              )}
              {environment.onMoveBackToLocal && (
                <Button
                  size="small"
                  variant="primary"
                  testID="bot-chat-move-local"
                  onPress={environment.onMoveBackToLocal}
                >
                  Move back to local
                </Button>
              )}
            </View>
          )}
        </View>
      ) : (
        <>
          {environment.connecting && (
            <Text
              testID="bot-chat-connecting"
              accessibilityLiveRegion="polite"
              className="px-2 text-label text-fg-muted"
            >
              {`Connecting to ${environment.environmentName}…`}
            </Text>
          )}
          {environment.localOffline && (
            <View testID="bot-chat-offline-strip" className="gap-2">
              <Callout tone="warning">
                {environment.queuedEvents > 0
                  ? `${environment.environmentName} offline · ${environment.queuedEvents} ${environment.queuedEvents === 1 ? "event" : "events"} queued; resumes when back online.`
                  : `${environment.environmentName} offline · resumes when back online.`}
              </Callout>
              {environment.onMoveToCloud && (
                <View className="items-end">
                  <Button
                    size="small"
                    variant="secondary"
                    testID="bot-chat-move-cloud"
                    onPress={environment.onMoveToCloud}
                  >
                    Move to cloud environment
                  </Button>
                </View>
              )}
            </View>
          )}

          {model.botName !== undefined && model.readiness && (
            <BotModelFixCard
              botName={model.botName}
              runtime={model.runtime}
              readiness={model.readiness}
              onOpenModelSettings={model.onOpenModelSettings}
              onSignIn={model.onSignIn}
              signingIn={model.signingIn}
            />
          )}

          {voice.notice !== null && (
            <Text testID="bot-voice-notice" className="px-2 text-caption text-fg-subtle">
              {voice.notice}
            </Text>
          )}

          {voice.phase === "transcribed" && (
            <Text testID="bot-voice-transcribed-hint" className="px-2 text-caption text-fg-subtle">
              Dictation result is in the input; review before sending
            </Text>
          )}

          <View className="flex-row items-end gap-2">
            {voice.phase === "recording" ? (
              <View
                testID="bot-voice-waveform"
                accessibilityLiveRegion="polite"
                style={[
                  styles.recordingBar,
                  { backgroundColor: colors.surfaceCard, borderColor: colors.accent },
                ]}
              >
                <View className="flex-row items-center gap-[3px]">
                  {WAVE_BARS.map((bar) => (
                    <View
                      key={bar.id}
                      style={[
                        styles.waveBar,
                        {
                          height: bar.height,
                          backgroundColor: voice.canceling ? colors.danger : colors.accent,
                        },
                      ]}
                    />
                  ))}
                </View>
                <View className="flex-1" />
                <Text className="text-body text-fg-muted">
                  {formatRecordingElapsed(voice.elapsedSeconds)}
                </Text>
              </View>
            ) : (
              <View
                style={[styles.inputPill, { backgroundColor: colors.surfaceCard }]}
                className="flex-1 flex-row items-end"
              >
                <TextInput
                  ref={inputRef}
                  testID="bot-chat-input"
                  accessibilityLabel={input.botName ? `Message ${input.botName}` : "Message Bot"}
                  value={input.draft}
                  onChangeText={(text) => {
                    input.onDraftChange(text);
                    if (text.length === 0) voice.clearTranscribedHint();
                  }}
                  placeholder={input.botName ? `Message ${input.botName}` : "Message Bot"}
                  placeholderTextColor={colors.fgSubtle}
                  editable={input.editable}
                  multiline
                  className="max-h-[120px] min-h-[44px] flex-1 px-4 py-2.5 text-title text-fg"
                />
              </View>
            )}

            {voice.phase !== "recording" &&
              (input.showStop ? (
                <Pressable
                  testID="bot-chat-stop"
                  accessibilityRole="button"
                  accessibilityLabel={input.stopping ? "Stopping" : "Stop"}
                  accessibilityState={{ disabled: input.stopping, busy: input.stopping }}
                  disabled={input.stopping}
                  onPress={input.onStop}
                  className="h-[48px] w-[48px] shrink-0 items-center justify-center rounded-full bg-fill-regular active:opacity-60"
                >
                  {input.stopping ? (
                    <ActivityIndicator color={colors.fg} />
                  ) : (
                    <Icon accessible={false} name="stop" size={16} color={colors.fg} />
                  )}
                </Pressable>
              ) : (
                input.draft.trim().length > 0 && (
                  <Pressable
                    testID="bot-chat-send"
                    accessibilityRole="button"
                    accessibilityLabel="Send"
                    accessibilityState={{ disabled: !input.canSend }}
                    disabled={!input.canSend}
                    onPress={input.onSend}
                    style={[
                      styles.roundButton,
                      { backgroundColor: input.canSend ? colors.accent : colors.fillStrong },
                    ]}
                  >
                    <Icon
                      accessible={false}
                      name="arrow-up"
                      size={18}
                      color={input.canSend ? colors.fgOnAccent : colors.fgDisabled}
                    />
                  </Pressable>
                )
              ))}

            {voice.available && (
              <Pressable
                testID="bot-chat-mic"
                accessibilityRole="button"
                accessibilityLabel="Hold to talk"
                accessibilityState={{ busy: voice.phase === "recording" }}
                disabled={environment.localOffline}
                onPressIn={input.onMicPressIn}
                onPressOut={input.onMicPressOut}
                onResponderMove={input.onMicMove}
                style={[
                  styles.roundButton,
                  {
                    backgroundColor:
                      voice.phase === "recording" ? colors.accent : colors.surfaceCard,
                  },
                ]}
              >
                <Icon
                  accessible={false}
                  name={voice.phase === "recording" ? "mic" : "mic-outline"}
                  size={20}
                  color={voice.phase === "recording" ? colors.fgOnAccent : colors.fg}
                />
              </Pressable>
            )}
          </View>

          {voice.phase === "recording" && (
            <Text
              testID="bot-voice-recording-hint"
              className="text-center text-caption text-fg-subtle"
            >
              {voice.canceling
                ? "Release to cancel dictation"
                : "Release to transcribe; not sent automatically · swipe up to cancel"}
            </Text>
          )}
        </>
      )}
    </View>
  );
}
