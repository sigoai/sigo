// iOS chat view (IOSChat board, decisions 0028-0034): glass segmented control `Terminal | Chat` below the nav bar, bottom-aligned messages,
// and a request card pinned above the composer when the terminal awaits a reply. Uses the system text input (CJK IME works natively) with no key bar in chat.
// Presentation only: does not read conversation logs or write directly to the terminal; delegates everything via callbacks. Page header (back, title, pane map) belongs to the screen shell.
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { ChatComposer } from "../chat-composer/ChatComposer.tsx";
import { ChatSurface } from "../chat/ChatSurface.tsx";
import { RequestCard, type RequestCardProps } from "../request-card/RequestCard.tsx";
import type { ChatEntry, ChatTool } from "./chatThreadTypes.ts";

/** Request card data; callbacks are supplied by ChatThread's `onKey` / `onTerminal` / `onInbox`. */
export type ChatRequest = Omit<RequestCardProps, "onKey" | "onTerminal" | "onInbox">;

export interface ChatThreadProps {
  readonly entries: readonly ChatEntry[];
  /** Request card shown when the terminal is blocked; `requestMode` is determined by whether `options` is present. */
  readonly request?: ChatRequest | undefined;
  /** Send text from the composer (trimmed, non-empty). Sending takes control and delivers to the same terminal. */
  readonly onSend: (text: string) => void;
  /** Key or option pressed on the request card. */
  readonly onKey: (key: string) => void;
  /** Segmented control "Terminal" and request card "Open in terminal": switch to the terminal view. */
  readonly onTerminal: () => void;
  /** Request card "N more": jump back to Inbox. */
  readonly onInbox: () => void;
  /** "Attach image or paste screenshot" on the left of the composer; hidden if omitted. */
  readonly onAttach?: (() => void) | undefined;
}

export function ChatThread({
  entries,
  request,
  onSend,
  onKey,
  onTerminal,
  onInbox,
  onAttach,
}: ChatThreadProps) {
  const [draft, setDraft] = useState("");
  function send() {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
  }
  return (
    <ChatSurface
      banner={<ChatViewSwitch onTerminal={onTerminal} />}
      footer={
        <View className="gap-[10px]">
          {request && (
            <View className="px-[12px]">
              <RequestCard {...request} onKey={onKey} onTerminal={onTerminal} onInbox={onInbox} />
            </View>
          )}
          <ChatComposer
            value={draft}
            onChangeText={setDraft}
            placeholder="Message claude"
            onSend={send}
            onStop={() => undefined}
            busy={false}
            ready
            sendLabel="Send"
            stopLabel="Stop"
            {...(onAttach && {
              onPickUpload: { label: "Attach image or paste screenshot", onPress: onAttach },
            })}
            testID="chat-thread-composer"
          />
        </View>
      }
    >
      {(footerHeight) => (
        <ScrollView
          testID="chat-thread-messages"
          contentContainerClassName="grow justify-end gap-[14px] px-[16px]"
          contentContainerStyle={{ paddingBottom: footerHeight + 14 }}
        >
          {entries.map((entry) => (
            <ChatEntryView key={entry.id} entry={entry} />
          ))}
        </ScrollView>
      )}
    </ChatSurface>
  );
}

/** Glass segmented control: "Chat" is active, "Terminal" switches to the terminal view (IOSTerminal). */
function ChatViewSwitch({ onTerminal }: { onTerminal: () => void }) {
  return (
    <View className="items-center pb-[12px] pt-[6px]">
      <View
        testID="chat-thread-view-switch"
        accessibilityRole="tablist"
        accessibilityLabel="View"
        className="h-[34px] flex-row rounded-full border-[0.5px] border-line-glass p-[2px]"
      >
        <GlassBackdrop shape="capsule" />
        <Pressable
          testID="chat-thread-view-terminal"
          accessibilityRole="tab"
          accessibilityState={{ selected: false }}
          onPress={onTerminal}
          className="h-[28px] w-[68px] items-center justify-center rounded-full"
        >
          <Text className="text-label font-medium text-fg-muted">Terminal</Text>
        </Pressable>
        <View
          testID="chat-thread-view-chat"
          accessibilityRole="tab"
          accessibilityState={{ selected: true }}
          className="h-[28px] w-[68px] items-center justify-center rounded-full bg-fill-selected"
        >
          <Text className="text-label font-semibold text-fg">Chat</Text>
        </View>
      </View>
    </View>
  );
}

function ChatEntryView({ entry }: { entry: ChatEntry }) {
  switch (entry.kind) {
    case "separator":
      return (
        <View
          accessibilityRole="text"
          accessibilityLabel={entry.label}
          className="flex-row items-center gap-[10px]"
        >
          <View className="h-[0.5px] flex-1 bg-line-hair" />
          <Text className="text-caption text-fg-subtle">
            {entry.label} · {entry.time}
          </Text>
          <View className="h-[0.5px] flex-1 bg-line-hair" />
        </View>
      );
    case "user":
      return (
        <View className="max-w-[80%] self-end rounded-[18px] bg-surface-card-plain px-[14px] py-[9px]">
          <Text className="text-callout text-fg">{entry.text}</Text>
        </View>
      );
    case "agent":
      return (
        <Text className="text-callout text-fg">
          {entry.spans.map((span, index) =>
            typeof span === "string" ? (
              span
            ) : (
              <Text
                // Spans have no stable id: messages are appended block by block (decision 0033) without mid-insertion, so order is identity.
                // oxlint-disable-next-line react/no-array-index-key -- spans are appended by block, so order is identity
                key={index}
                className="rounded-sm bg-fill-key font-mono text-keycap text-accent"
              >
                {span.code}
              </Text>
            ),
          )}
        </Text>
      );
    case "tools":
      return (
        <View className="-mx-[8px]">
          {entry.tools.map((tool) => (
            <ChatToolRow key={tool.id} tool={tool} />
          ))}
        </View>
      );
    case "checklist":
      return (
        <View className="gap-[6px]">
          <Text className="text-callout text-fg">{entry.title}</Text>
          {entry.items.map((item) => (
            <View key={item.id} className="flex-row items-center gap-[8px]">
              <View className="h-[7px] w-[7px] rounded-full bg-status-done" />
              <Text className="w-[76px] font-mono text-label text-fg-muted">{item.id}</Text>
              <Text className="text-body text-fg-muted">{item.label}</Text>
            </View>
          ))}
        </View>
      );
  }
}

const TOOL_ICONS = {
  command: "terminal-outline",
  file: "document-text-outline",
  thinking: "time-outline",
} as const;

function ChatToolRow({ tool }: { tool: ChatTool }) {
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      <Pressable
        testID={`chat-thread-tool-${tool.id}`}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={[tool.label, tool.summary, tool.done ? "Done" : undefined]
          .filter(Boolean)
          .join(", ")}
        onPress={() => setExpanded(!expanded)}
        className="h-[40px] flex-row items-center gap-[9px] rounded-lg px-[8px] active:bg-fill-key"
      >
        <Icon
          name={expanded ? "chevron-down" : "chevron-forward"}
          size={11}
          color={colors.fgSubtle}
        />
        <Icon name={TOOL_ICONS[tool.kind]} size={15} color={colors.fgMuted} />
        <Text
          className={
            tool.kind === "command"
              ? "font-mono text-label text-fg"
              : tool.kind === "thinking"
                ? "flex-1 text-body text-fg-subtle"
                : "text-body text-fg"
          }
        >
          {tool.label}
        </Text>
        {tool.kind !== "thinking" && (
          <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-subtle">
            {tool.summary}
          </Text>
        )}
        {tool.done && <View className="h-[7px] w-[7px] rounded-full bg-status-done" />}
      </Pressable>
      {expanded && tool.detail && (
        <Text className="ml-[36px] font-mono text-label text-fg-muted">{tool.detail}</Text>
      )}
    </View>
  );
}
