import type { ConversationNeedsTerminal } from "@sigo/conversations/client";
import { CHAT_NEEDS_TERMINAL_COPY, CHAT_NEEDS_TERMINAL_TITLE } from "@sigo/conversations/headless";
import { View } from "react-native";

import { Callout } from "./ui/index.ts";

/** Top callout stack above the mobile Chat thread: Needs-the-terminal detour, transient action notice, and offline snapshot note. */
export function TerminalChatBanners({
  needsTerminal,
  notice,
  saved,
  onTerminal,
  onNeedsTerminalOpen,
}: {
  readonly needsTerminal?: ConversationNeedsTerminal | undefined;
  readonly notice: { readonly text: string; readonly terminal: boolean };
  readonly saved: boolean;
  readonly onTerminal: () => void;
  readonly onNeedsTerminalOpen?: (() => void) | undefined;
}) {
  return (
    <>
      {needsTerminal && (
        <View className="px-4 pb-2">
          <Callout
            tone="warning"
            alert
            title={CHAT_NEEDS_TERMINAL_TITLE}
            testID="chat-needs-terminal"
            action={{
              label: "Open in terminal",
              testID: "chat-needs-terminal-open",
              onPress: onNeedsTerminalOpen ?? onTerminal,
            }}
          >
            {CHAT_NEEDS_TERMINAL_COPY[needsTerminal.reason]}
          </Callout>
        </View>
      )}
      {notice.text !== "" && (
        <View className="px-4 pb-2">
          <Callout
            tone="warning"
            alert
            testID="terminal-chat-notice"
            {...(notice.terminal && { action: { label: "Open in terminal", onPress: onTerminal } })}
          >
            {notice.text}
          </Callout>
        </View>
      )}
      {saved && (
        <View className="px-4 pb-2">
          <Callout tone="warning" testID="chat-offline-snapshot">
            Showing last known messages. This snapshot is not live.
          </Callout>
        </View>
      )}
    </>
  );
}
