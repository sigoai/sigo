// iOS / Android Chat view (IOSChat board, decisions 0034, 0091, 0094, 0095): bottom-aligned messages that follow the
// latest entry while the reader is at the bottom, older pages on scroll to the top, and the request card pinned above
// the composer. The composer is the system text input (CJK IME works natively), with no key bar.
// Presentation only: conversation data and sending come in through props; the view switch lives in the screen header.
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Skeleton, SkeletonBlocks } from "../../primitives/skeleton/Skeleton.tsx";
import { ChatComposer } from "../chat-composer/ChatComposer.tsx";
import { ChatSurface } from "../chat/ChatSurface.tsx";
import { RequestCard, type RequestCardProps } from "../request-card/RequestCard.tsx";
import { ChatEntryView } from "./ChatEntryView.tsx";
import type { ChatEntry } from "./chatThreadTypes.ts";

/** Request card data; callbacks are supplied by ChatThread's `onKey` / `onTerminal` / `onInbox`. */
export type ChatRequest = Omit<RequestCardProps, "onKey" | "onTerminal" | "onInbox">;

/** What the thread shows (decision 0091): the conversation, a skeleton, or a notice instead of it. */
export type ChatStatus = "open" | "loading" | "notStarted" | "unavailable" | "error";

export interface ChatThreadProps {
  readonly entries: readonly ChatEntry[];
  readonly status?: ChatStatus | undefined;
  /** Replaces the notice's default detail, such as why Chat is unavailable. */
  readonly statusDetail?: string | undefined;
  /** "Try again" on the error notice; hidden when omitted. */
  readonly onRetry?: (() => void) | undefined;
  /** Request card shown when the terminal is blocked; `requestMode` is determined by whether `options` is present. */
  readonly request?: ChatRequest | undefined;
  /** Send the composer text (trimmed, non-empty); resolves false when it did not go out, and the text comes back. */
  readonly onSend: (text: string) => Promise<boolean>;
  /** Key or option pressed on the request card. */
  readonly onKey: (key: string) => void;
  /** "Open in terminal" and "Handle in terminal": switch to the terminal view. */
  readonly onTerminal: () => void;
  /** Request card "N more": jump back to Inbox. */
  readonly onInbox: () => void;
  /** "Attach image or paste screenshot" on the left of the composer; hidden if omitted. */
  readonly onAttach?: (() => void) | undefined;
  /** An earlier page is loading: shows the "Loading earlier messages" pill. */
  readonly loadingOlder?: boolean | undefined;
  /** Earlier messages exist: called when the reader scrolls near the top. */
  readonly onLoadOlder?: (() => void) | undefined;
  /** The agent's name for the composer placeholder. */
  readonly agentName?: string | undefined;
}

const NOTICES: Record<
  Exclude<ChatStatus, "open" | "loading">,
  { readonly icon: IconName; readonly title: string; readonly detail: string }
> = {
  notStarted: {
    icon: "chatbubbles-outline",
    title: "No conversation yet",
    detail: "Messages you send here start one in this terminal.",
  },
  unavailable: {
    icon: "ban-outline",
    title: "Chat isn't available for this terminal",
    detail: "The terminal view still works.",
  },
  error: {
    icon: "warning-outline",
    title: "Couldn't load this conversation",
    detail: "Reading the transcript failed. The terminal is unaffected.",
  },
};

/** Distance from an edge that still counts as being at it. */
const EDGE = 48;
/** Text-line bars under the first bubble, as on the board (static classes so NativeWind sees them). */
const SKELETON = [
  "w-[92%]",
  "w-[80%]",
  "w-[46%]",
  "w-[58%]",
  "w-[64%]",
  "w-[88%]",
  "w-[70%]",
] as const;

export function ChatThread({
  entries,
  status = "open",
  statusDetail,
  onRetry,
  request,
  onSend,
  onKey,
  onTerminal,
  onInbox,
  onAttach,
  loadingOlder = false,
  onLoadOlder,
  agentName = "claude",
}: ChatThreadProps) {
  const [draft, setDraft] = useState("");
  const scroll = useRef<ScrollViewInstance>(null);
  /** Following the latest entry: true until the reader scrolls up, and again once they are back at the bottom. */
  const following = useRef(true);
  const offsets = useRef(new Map<string, number>());

  function send() {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    following.current = true;
    // A message that did not go out is not lost: it comes back for the user to send again or edit.
    void onSend(text).then((sent) => {
      if (!sent) setDraft((current) => current || text);
    });
  }

  function onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    following.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - EDGE;
    if (contentOffset.y < EDGE && !loadingOlder) onLoadOlder?.();
  }

  const showComposer = status === "open" || status === "loading" || status === "notStarted";
  const notice = status !== "open" && status !== "loading" ? NOTICES[status] : undefined;
  return (
    <ChatSurface
      footer={
        showComposer ? (
          <View className="gap-[10px]">
            {request && (
              <View className="px-[12px]">
                <RequestCard {...request} onKey={onKey} onTerminal={onTerminal} onInbox={onInbox} />
              </View>
            )}
            <ChatComposer
              value={draft}
              onChangeText={setDraft}
              placeholder={`Message ${agentName}`}
              onSend={send}
              onStop={() => undefined}
              busy={false}
              ready={status === "open" || status === "notStarted"}
              sendLabel="Send"
              stopLabel="Stop"
              {...(onAttach && {
                onPickUpload: { label: "Attach image or paste screenshot", onPress: onAttach },
              })}
              testID="chat-thread-composer"
            />
          </View>
        ) : null
      }
    >
      {(footerHeight) =>
        notice ? (
          <StatusNotice
            status={status}
            notice={notice}
            detail={statusDetail}
            onRetry={onRetry}
            onTerminal={onTerminal}
          />
        ) : status === "loading" ? (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="Loading conversation"
            testID="chat-thread-loading"
            className="flex-1"
          >
            <SkeletonBlocks className="flex-1 justify-end gap-[14px] px-[16px]">
              <Skeleton className="h-[44px] w-[62%] self-end rounded-[18px]" />
              {SKELETON.map((width) => (
                <Skeleton key={width} className={`h-[12px] rounded-[6px] ${width}`} />
              ))}
              <View style={{ height: footerHeight }} />
            </SkeletonBlocks>
          </View>
        ) : (
          <View className="flex-1">
            <ScrollView
              ref={scroll}
              testID="chat-thread-messages"
              contentContainerClassName="grow justify-end gap-[14px] px-[16px] pt-[14px]"
              contentContainerStyle={{ paddingBottom: footerHeight + 14 }}
              // Earlier pages arrive above what the reader is looking at; keep it in place.
              maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
              onScroll={onScroll}
              scrollEventThrottle={100}
              onContentSizeChange={() => {
                if (following.current) scroll.current?.scrollToEnd({ animated: false });
              }}
              keyboardDismissMode="interactive"
            >
              {entries.map((entry) => (
                <View
                  key={entry.id}
                  onLayout={(event) => offsets.current.set(entry.id, event.nativeEvent.layout.y)}
                >
                  <ChatEntryView
                    entry={entry}
                    onResult={(id) => {
                      const y = offsets.current.get(id);
                      if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - 16) });
                    }}
                  />
                </View>
              ))}
            </ScrollView>
            {loadingOlder && <OlderPill />}
          </View>
        )
      }
    </ChatSurface>
  );
}

function OlderPill() {
  const colors = useThemeColors();
  return (
    <View className="absolute inset-x-0 top-[8px] items-center" pointerEvents="none">
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="Loading earlier messages"
        className="h-[30px] flex-row items-center gap-[8px] overflow-hidden rounded-full border-[0.5px] border-line-glass px-[12px]"
      >
        <GlassBackdrop shape="capsule" />
        <ActivityIndicator size="small" color={colors.fgMuted} />
        <Text className="text-label text-fg-muted">Loading earlier messages</Text>
      </View>
    </View>
  );
}

function StatusNotice({
  status,
  notice,
  detail,
  onRetry,
  onTerminal,
}: {
  readonly status: ChatStatus;
  readonly notice: (typeof NOTICES)[keyof typeof NOTICES];
  readonly detail: string | undefined;
  readonly onRetry: (() => void) | undefined;
  readonly onTerminal: () => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      accessibilityRole="summary"
      testID="chat-thread-status"
      className="flex-1 items-center justify-center gap-[8px] px-[36px] pb-[24px]"
    >
      <View className="mb-[6px] h-[52px] w-[52px] items-center justify-center rounded-full bg-fill-faint">
        <Icon
          name={notice.icon}
          size={22}
          color={status === "error" ? colors.danger : colors.fgMuted}
        />
      </View>
      <Text accessibilityRole="header" className="text-center text-title font-semibold text-fg">
        {notice.title}
      </Text>
      <Text className="text-center text-body text-fg-muted">{detail ?? notice.detail}</Text>
      {status !== "notStarted" && (
        <View className="mt-[8px] flex-row gap-[8px]">
          {status === "error" && onRetry && (
            <Button variant="primary" size="large" onPress={onRetry} testID="chat-thread-retry">
              Try again
            </Button>
          )}
          <Button
            variant="secondary"
            size="large"
            onPress={onTerminal}
            testID="chat-thread-terminal"
          >
            Open in terminal
          </Button>
        </View>
      )}
    </View>
  );
}
