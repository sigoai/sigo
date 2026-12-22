import { type Accessor, Text, View } from "nsh";

import { Button } from "../ui/index.ts";
import { ChatNotice, type ChatNoticeVm } from "./ChatNotice.tsx";

export interface ChatComposerBannersProps {
  readonly needsTerminalMessage: Accessor<string | null>;
  readonly draftConflict: Accessor<string | null>;
  readonly notice: Accessor<ChatNoticeVm | null>;
  readonly onReplaceAndSend: () => void;
  readonly onDismissDraftConflict: () => void;
  readonly onDismissNotice: () => void;
  readonly onOpenTerminal: () => void;
}

/** What the pane has to say right above the message field: ADR-0086 prompts and failed actions. */
export function ChatComposerBanners(props: ChatComposerBannersProps) {
  return (
    <>
      {() => {
        const message = props.needsTerminalMessage();
        if (!message) return null;
        return (
          <View
            testID="chat-needs-terminal-banner"
            class="mx-3 mb-1.5 flex-row items-center justify-between gap-2 rounded-(--radius-row) corner-squircle border border-status-attention bg-surface-card px-3 py-2"
          >
            <Text class="flex-1 text-(--text-body) text-status-attention">
              {`Needs the terminal: ${message}`}
            </Text>
            <Button
              testID="chat-needs-terminal-open"
              variant="primary"
              size="sm"
              label="Open in terminal"
              accessibilityLabel="Open in terminal"
              onPress={props.onOpenTerminal}
            />
          </View>
        );
      }}

      {() => {
        const conflict = props.draftConflict();
        if (conflict === null) return null;
        return (
          <View
            testID="chat-draft-conflict-banner"
            class="mx-3 mb-1.5 flex-row items-center justify-between gap-2 rounded-(--radius-row) corner-squircle border border-status-attention bg-surface-card px-3 py-2"
          >
            <Text class="flex-1 text-(--text-body) text-fg">
              {conflict.length > 0
                ? `Terminal input already has unsent text ("${conflict}").`
                : "Terminal input already has unsent text."}
            </Text>
            <View class="flex-row items-center gap-1.5">
              <Button
                testID="chat-replace-and-send"
                variant="primary"
                size="sm"
                label="Replace and send"
                accessibilityLabel="Replace terminal draft and send"
                onPress={props.onReplaceAndSend}
              />
              <Button
                testID="chat-draft-open-terminal"
                variant="secondary"
                size="sm"
                label="Open terminal"
                accessibilityLabel="Open in terminal"
                onPress={props.onOpenTerminal}
              />
              <Button
                variant="ghost"
                size="sm"
                label="Dismiss"
                accessibilityLabel="Dismiss draft conflict"
                onPress={props.onDismissDraftConflict}
              />
            </View>
          </View>
        );
      }}

      <ChatNotice notice={props.notice} onDismiss={props.onDismissNotice} />
    </>
  );
}
