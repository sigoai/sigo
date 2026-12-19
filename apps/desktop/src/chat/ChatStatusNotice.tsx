import { type Accessor, Text, View } from "nsh";

import type { ChatFontMetrics, ChatVisualTokens } from "./tokens.ts";

export interface ChatStatusNoticeProps {
  readonly status: Accessor<string>;
  readonly agentName: Accessor<string>;
  readonly terminalLabel: Accessor<string>;
  readonly unavailableMessage: Accessor<string | null>;
  readonly lastError: Accessor<string | null>;
  readonly tokens: Accessor<ChatVisualTokens>;
  readonly fonts: Accessor<ChatFontMetrics>;
  readonly onRetry: () => void;
  readonly onSwitchToTerminal: () => void;
}

/**
 * Plainer empty, unavailable, and error state blocks matching `ChatThread.dc.html` and decision
 * 0119 §5 / ADR-0086.
 */
export function ChatStatusNotice(props: ChatStatusNoticeProps) {
  return (
    <View class="flex-1 justify-end p-4">
      {() => {
        const currentStatus = props.status();
        const t = props.tokens();
        const f = props.fonts();

        if (currentStatus === "unavailable") {
          return (
            <View
              testID="chat-state-unavailable"
              class="gap-2 rounded-lg p-4"
              style={{
                backgroundColor: t.surfaceCard,
                borderWidth: 1,
                borderColor: t.lineHair,
                borderRadius: t.radiusCard,
              }}
            >
              <Text class="font-medium" style={{ color: t.fg, fontSize: f.bodyPx }}>
                Chat is not available for this terminal
              </Text>
              <Text style={{ color: t.fgMuted, fontSize: f.secondaryPx }}>
                {props.unavailableMessage() ??
                  "Chat is not available for this terminal. The terminal still works."}
              </Text>
              <View class="flex-row pt-1">
                <View
                  testID="chat-unavailable-open-terminal"
                  role="button"
                  class="rounded px-3 py-1.5"
                  style={{ backgroundColor: t.fillPrimary, borderRadius: t.radiusRow }}
                  onPress={props.onSwitchToTerminal}
                >
                  <Text
                    class="font-medium"
                    style={{ color: t.fgOnPrimary, fontSize: f.secondaryPx }}
                  >
                    Open in terminal
                  </Text>
                </View>
              </View>
            </View>
          );
        }

        if (currentStatus === "error" || currentStatus === "ended") {
          return (
            <View
              testID="chat-state-error"
              class="gap-2 rounded-lg p-4"
              style={{
                backgroundColor: t.surfaceCard,
                borderWidth: 1,
                borderColor: t.danger,
                borderRadius: t.radiusCard,
              }}
            >
              <Text class="font-medium" style={{ color: t.danger, fontSize: f.bodyPx }}>
                Could not load this conversation
              </Text>
              <Text style={{ color: t.fgMuted, fontSize: f.secondaryPx }}>
                Reading the transcript failed. The terminal is unaffected.
              </Text>
              {props.lastError() ? (
                <View
                  class="rounded p-2"
                  style={{ backgroundColor: t.fillFaint, borderRadius: t.radiusRow }}
                >
                  <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                    {props.lastError() ?? ""}
                  </Text>
                </View>
              ) : null}
              <View class="flex-row gap-2 pt-1">
                <View
                  testID="chat-error-retry"
                  role="button"
                  class="rounded px-3 py-1.5"
                  style={{ backgroundColor: t.fillPrimary, borderRadius: t.radiusRow }}
                  onPress={props.onRetry}
                >
                  <Text
                    class="font-medium"
                    style={{ color: t.fgOnPrimary, fontSize: f.secondaryPx }}
                  >
                    Try again
                  </Text>
                </View>
                <View
                  testID="chat-error-open-terminal"
                  role="button"
                  class="rounded px-3 py-1.5"
                  style={{ backgroundColor: t.fillRegular, borderRadius: t.radiusRow }}
                  onPress={props.onSwitchToTerminal}
                >
                  <Text style={{ color: t.fg, fontSize: f.secondaryPx }}>Open in terminal</Text>
                </View>
              </View>
            </View>
          );
        }

        return (
          <View
            testID="chat-state-empty"
            class="gap-2 rounded-lg p-4"
            style={{
              backgroundColor: t.surfaceCard,
              borderWidth: 1,
              borderColor: t.lineHair,
              borderRadius: t.radiusCard,
            }}
          >
            <Text class="font-medium" style={{ color: t.fg, fontSize: f.bodyPx }}>
              {currentStatus === "connecting" ? "Loading conversation" : "What should we work on?"}
            </Text>
            <Text style={{ color: t.fgMuted, fontSize: f.secondaryPx }}>
              {currentStatus === "connecting"
                ? `Connecting to ${props.terminalLabel() || props.agentName()}...`
                : `Messages you send here start a conversation in this ${props.agentName()} terminal.`}
            </Text>
            {currentStatus !== "connecting" ? (
              <View class="flex-row gap-3 pt-1">
                <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                  / Commands and skills
                </Text>
                <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                  @ Files and folders
                </Text>
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
