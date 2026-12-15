// Chat thread footer: request card, file and command pickers, settings, upload status, and the composer.
import type { ConversationCommand, ConversationConfigOption } from "@sigo/conversations/contract";
import type { ChatFileMatch } from "@sigo/files/client";
import type { Dispatch, SetStateAction } from "react";
import { Text, View } from "react-native";

import { surfaceFade } from "../../foundation/surfaceFade.ts";
import { RequestCard } from "../request-card/RequestCard.tsx";
import { ChatCommandPicker } from "./ChatCommandPicker.tsx";
import { ChatFilePicker } from "./ChatFilePicker.tsx";
import { ChatSettings } from "./ChatSettings.tsx";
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
  readonly onSend: () => void;
  readonly onStop: (() => Promise<void>) | undefined;
  readonly stopping: boolean;
  readonly setStopping: (stopping: boolean) => void;
  readonly status: ChatStatus;
  readonly onAttachRefused: (() => void) | undefined;
  readonly attach: ChatThreadProps["attach"];
  readonly track: (upload: Promise<string | undefined>) => void;
  readonly onAttach: (() => void) | undefined;
}

export interface ChatThreadOverlays {
  readonly request: ChatThreadProps["request"];
  readonly onKey: ChatThreadProps["onKey"];
  readonly onAnswer: ChatThreadProps["onAnswer"];
  readonly onTerminal: () => void;
  readonly onInbox: ChatThreadProps["onInbox"];
  readonly suggestions: readonly ChatFileMatch[];
  readonly onPick: (match: ChatFileMatch) => void;
  readonly commandMatches: readonly ConversationCommand[];
  readonly onPickCommand: (command: ConversationCommand) => void;
  readonly settings: readonly ConversationConfigOption[] | undefined;
  readonly onSetting: ChatThreadProps["onSetting"];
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
  return (
    <View style={{ experimental_backgroundImage: surfaceFade(fadeColor, "bottom", 45) }}>
      {overlays.jumpShown && <JumpToLatest onPress={overlays.onJumpToLatest} />}
      <View className="gap-[10px]">
        {overlays.request && (
          <View className="px-[12px]">
            <RequestCard
              {...overlays.request}
              onKey={overlays.onKey}
              onAnswer={overlays.onAnswer}
              onTerminal={overlays.onTerminal}
              onInbox={overlays.onInbox}
            />
          </View>
        )}
        {overlays.suggestions.length > 0 && (
          <ChatFilePicker files={overlays.suggestions} onPick={overlays.onPick} />
        )}
        {overlays.commandMatches.length > 0 && (
          <ChatCommandPicker commands={overlays.commandMatches} onPick={overlays.onPickCommand} />
        )}
        {overlays.settings && overlays.settings.length > 0 && overlays.onSetting && (
          <ChatSettings settings={overlays.settings} onSetting={overlays.onSetting} />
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
        onSend={composer.onSend}
        // While the agent works, an empty draft has nothing to send: Stop takes Send's place (0108).
        onStop={
          composer.onStop !== undefined && composer.draft.trim() === "" && overlays.uploading === 0
            ? () => {
                if (composer.stopping) return;
                composer.setStopping(true);
                void composer.onStop?.().finally(() => composer.setStopping(false));
              }
            : undefined
        }
        stopLabel={composer.stopping ? "Stopping" : "Stop"}
        ready={composer.status === "open" || composer.status === "notStarted"}
        sending={overlays.uploading > 0}
        sendingLabel="Uploading image"
        leading={
          composer.onAttachRefused ? (
            <ChatThreadComposerAttach
              testID="chat-thread-composer-upload-refused"
              label="Attach image or paste screenshot"
              onPress={composer.onAttachRefused}
              refused
            />
          ) : composer.attach ? (
            composer.attach(composer.track)
          ) : composer.onAttach ? (
            <ChatThreadComposerAttach
              testID="chat-thread-composer-upload-pick"
              label="Attach image or paste screenshot"
              onPress={composer.onAttach}
            />
          ) : undefined
        }
        testID="chat-thread-composer"
      />
    </View>
  );
}
