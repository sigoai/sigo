// Chat thread footer: request card, file and command pickers, upload status, and the composer.
import type { ConversationCommand } from "@sigo/conversations/contract";
import type { ChatFileMatch } from "@sigo/files/client";
import type { Dispatch, SetStateAction } from "react";
import { Pressable, Text, View } from "react-native";
import { KeyboardController, useKeyboardState } from "react-native-keyboard-controller";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { surfaceFade } from "../../foundation/surfaceFade.ts";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { RequestCard } from "../request-card/RequestCard.tsx";
import { ChatBackgroundStrip } from "./ChatBackgroundStrip.tsx";
import { ChatCommandPicker } from "./ChatCommandPicker.tsx";
import { ChatFilePicker } from "./ChatFilePicker.tsx";
import { ChatImageAttachments } from "./ChatImageAttachments.tsx";
import type { ChatThreadProps } from "./ChatThread.tsx";
import { ChatThreadComposer, ChatThreadComposerAttach } from "./ChatThreadComposer.tsx";
import { JumpToLatest, type ChatStatus } from "./ChatThreadNotices.tsx";

export interface ChatThreadComposerState {
  readonly draft: string;
  readonly setDraft: Dispatch<SetStateAction<string>>;
  readonly selection: { readonly start: number; readonly end: number } | undefined;
  readonly setSelection: (
    selection: { readonly start: number; readonly end: number } | undefined,
  ) => void;
  readonly onCaret: (end: number) => void;
  readonly agentName: string;
  readonly autoFocus: boolean | undefined;
  readonly onSend: () => void;
  readonly onStop: (() => Promise<void>) | undefined;
  readonly stopping: boolean;
  readonly setStopping: (stopping: boolean) => void;
  readonly status: ChatStatus;
  readonly images: ChatThreadProps["images"];
  readonly sendingImages: boolean;
  readonly onAttachRefused: (() => void) | undefined;
  readonly attach: ChatThreadProps["attach"];
  readonly track: (upload: Promise<string | undefined>) => void;
  readonly onAttach: (() => void) | undefined;
}

export interface ChatThreadOverlays {
  readonly request: ChatThreadProps["request"];
  readonly entries: ChatThreadProps["entries"];
  readonly onKey: ChatThreadProps["onKey"];
  readonly onAnswer: ChatThreadProps["onAnswer"];
  readonly onTerminal: () => void;
  readonly onInbox: ChatThreadProps["onInbox"];
  readonly suggestions: readonly ChatFileMatch[];
  readonly onPick: (match: ChatFileMatch) => void;
  readonly commandMatches: readonly ConversationCommand[];
  readonly onPickCommand: (command: ConversationCommand) => void;
  readonly uploading: number;
  readonly jumpShown: boolean;
  readonly onJumpToLatest: () => void;
}

export function ChatThreadFooter({
  composer,
  overlays,
  fadeColor,
}: {
  readonly composer: ChatThreadComposerState;
  readonly overlays: ChatThreadOverlays;
  readonly fadeColor: string;
}) {
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const hasAttachments = Boolean(composer.images?.items.length);
  return (
    <View className="bg-surface-canvas">
      <View
        pointerEvents="none"
        className="absolute inset-x-0 -top-[12px] h-[12px]"
        style={{ experimental_backgroundImage: surfaceFade(fadeColor, "bottom", 100) }}
      />
      {overlays.jumpShown && <JumpToLatest onPress={overlays.onJumpToLatest} />}
      <View className="gap-[10px]">
        {composer.status === "open" && (
          <ChatBackgroundStrip entries={overlays.entries} hidden={keyboardVisible} />
        )}
        {overlays.request && (
          <View className="px-[12px]">
            {keyboardVisible ? (
              <FoldedRequest question={overlays.request.question} />
            ) : (
              <RequestCard
                {...overlays.request}
                onKey={overlays.onKey}
                onAnswer={overlays.onAnswer}
                onTerminal={overlays.onTerminal}
                onInbox={overlays.onInbox}
              />
            )}
          </View>
        )}
        {overlays.suggestions.length > 0 && (
          <ChatFilePicker files={overlays.suggestions} onPick={overlays.onPick} />
        )}
        {overlays.commandMatches.length > 0 && (
          <ChatCommandPicker commands={overlays.commandMatches} onPick={overlays.onPickCommand} />
        )}
        {overlays.uploading > 0 && (
          <Text className="mx-[26px] text-[13px] leading-[18px] text-fg-subtle">
            {overlays.uploading === 1
              ? "Uploading 1 image"
              : `Uploading ${overlays.uploading} images`}
          </Text>
        )}
      </View>
      <ChatThreadComposer
        value={composer.draft}
        onChangeText={composer.setDraft}
        selection={composer.selection}
        onSelectionChange={({ nativeEvent }) => {
          composer.onCaret(nativeEvent.selection.end);
          composer.setSelection(undefined);
        }}
        placeholder={`Message ${composer.agentName}`}
        autoFocus={composer.autoFocus}
        onSend={composer.onSend}
        hasAttachments={hasAttachments}
        previews={
          hasAttachments && composer.images && <ChatImageAttachments {...composer.images} />
        }
        // While the agent works, an empty draft has nothing to send: Stop takes Send's place (0108).
        onStop={
          composer.onStop !== undefined &&
          composer.draft.trim() === "" &&
          overlays.uploading === 0 &&
          !hasAttachments
            ? () => {
                if (composer.stopping) return;
                composer.setStopping(true);
                void composer.onStop?.().finally(() => composer.setStopping(false));
              }
            : undefined
        }
        stopLabel={composer.stopping ? "Stopping" : "Stop"}
        ready={
          (composer.status === "open" || composer.status === "notStarted") &&
          !composer.images?.failed
        }
        sending={
          overlays.uploading > 0 || Boolean(composer.images?.pending) || composer.sendingImages
        }
        sendingLabel={composer.sendingImages ? "Sending" : "Uploading image"}
        leading={
          composer.onAttachRefused ? (
            <ChatThreadComposerAttach
              testID="chat-thread-composer-upload-refused"
              label="Attach images"
              onPress={composer.onAttachRefused}
              refused
            />
          ) : composer.attach ? (
            composer.attach(composer.track)
          ) : composer.onAttach ? (
            <ChatThreadComposerAttach
              testID="chat-thread-composer-upload-pick"
              label="Attach images"
              onPress={composer.onAttach}
            />
          ) : undefined
        }
        testID="chat-thread-composer"
      />
    </View>
  );
}

function FoldedRequest({ question }: { readonly question: string }) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Waiting for reply: ${question}`}
      accessibilityHint="Shows the full request"
      accessibilityState={{ expanded: false }}
      testID="chat-thread-folded-request"
      className="h-[44px] flex-row items-center gap-[8px] overflow-hidden rounded-full px-[14px]"
      onPress={() => void KeyboardController.dismiss()}
    >
      <GlassBackdrop shape="capsule" />
      <View className="h-[7px] w-[7px] rounded-full bg-status-attention" />
      <Text className="text-body font-semibold text-fg">Waiting for reply</Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
        {question}
      </Text>
      <Icon name="chevron-up" size={11} color={colors.fgSubtle} />
    </Pressable>
  );
}
