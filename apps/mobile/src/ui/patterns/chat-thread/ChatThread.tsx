// iOS / Android Chat view (IOSChat board, decisions 0034, 0091, 0094, 0095): bottom-aligned messages that follow the
// latest entry while the reader is at the bottom, older pages on scroll to the top, and the request card pinned above
// the composer. The composer is the system text input (CJK IME works natively), with no key bar.
// Presentation only: conversation data and sending come in through props; the view switch lives in the screen header.
import type { ConversationCommand, ConversationConfigOption } from "@sigo/conversations/contract";
import type { ChatFileMatch, SearchChatFiles } from "@sigo/files/client";
import * as Haptics from "expo-haptics";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Platform, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import {
  KeyboardChatScrollView,
  KeyboardController,
  type KeyboardChatScrollViewRef,
} from "react-native-keyboard-controller";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Skeleton, SkeletonBlocks } from "../../primitives/skeleton/Skeleton.tsx";
import { ChatSurface } from "../chat/ChatSurface.tsx";
import type { RequestCardProps } from "../request-card/RequestCard.tsx";
import { ChatEntryView } from "./ChatEntryView.tsx";
import { useChatThreadComposerBottomInset } from "./ChatThreadComposer.tsx";
import { ChatThreadFooter } from "./ChatThreadFooter.tsx";
import {
  CHAT_THREAD_NOTICES,
  FooterSpace,
  OlderPill,
  StatusNotice,
  type ChatStatus,
} from "./ChatThreadNotices.tsx";
import type { ChatEntry } from "./chatThreadTypes.ts";

export type { ChatStatus } from "./ChatThreadNotices.tsx";

/** Request card data; callbacks are supplied by ChatThread's `onKey` / `onTerminal` / `onInbox`. */
export type ChatRequest = Omit<RequestCardProps, "onKey" | "onAnswer" | "onTerminal" | "onInbox">;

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
  readonly offlineSnapshot?: boolean | undefined;
  /** Key or option pressed on the request card. */
  readonly onKey: (key: string) => void;
  /** Several questions answered on the request card (decision 0141): each question's picked option keys, in order. */
  readonly onAnswer?: ((picks: readonly (readonly string[])[]) => void) | undefined;
  /** "Open in terminal" and "Handle in terminal": switch to the terminal view. */
  readonly onTerminal: () => void;
  /** Request card "N more": jump back to Inbox. */
  readonly onInbox: () => void;
  /** "Attach image or paste screenshot" on the left of the composer; hidden if omitted. */
  readonly onAttach?: (() => void) | undefined;
  /**
   * A native control in the attach slot instead (the system paste button), given `track`: hand it an image upload that
   * resolves with what goes before the message (its path), and Send waits while it is on its way.
   */
  readonly attach?:
    | ((track: (upload: Promise<string | undefined>) => void) => ReactNode)
    | undefined;
  /** The agent takes no images (decision 0107): the attach button is greyed out, and tapping it explains why. */
  readonly onAttachRefused?: (() => void) | undefined;
  /** Stops the agent's turn; given while it works, an empty draft shows Stop instead of Send (decision 0108). */
  readonly onStop?: (() => Promise<void>) | undefined;
  /** Files for the `@` picker; without it, `@` is plain text. */
  readonly searchFiles?: SearchChatFiles | undefined;
  /** The agent's commands for the `/` picker, fetched each time it opens; without it, `/` is plain text. */
  readonly listCommands?: (() => Promise<readonly ConversationCommand[]>) | undefined;
  /** The agent's settings, one menu each above the composer (decision 0109); with `onSetting` to switch them. */
  readonly settings?: readonly ConversationConfigOption[] | undefined;
  readonly onSetting?: ((id: string, value: string) => void) | undefined;
  /** An earlier page is loading: shows the "Loading earlier messages" pill. */
  readonly loadingOlder?: boolean | undefined;
  /** Earlier messages exist: called when the reader scrolls near the top. */
  readonly onLoadOlder?: (() => void) | undefined;
  /** The agent's name for the composer placeholder. */
  readonly agentName?: string | undefined;
  /** Controlled composer draft; when omitted, ChatThread holds draft text internally. */
  readonly draft?: string | undefined;
  readonly onDraftChange?: Dispatch<SetStateAction<string>> | undefined;
}

/** `@` and what follows it right before the caret, as in Claude Code's own input. */
const MENTION = /(?:^|\s)@([^\s@]*)$/;
const SEARCH_DELAY_MS = 120;
/** `/` and a word up to the caret at the very start: an agent reads a command only there. */
const COMMAND_TYPED = /^\/(\S*)$/;
/** Commands the picker shows at once; typing narrows them. */
const COMMAND_ROWS = 6;

/** Distance from an edge that still counts as being at it. */
const EDGE = 48;
/** Space between the last entry and the composer above it. */
const END_GAP = 12;
/** A drag this far toward earlier messages puts the keyboard away. */
const DISMISS_DRAG = 16;
/** The list shows even if it has not landed at the end by then. */
const LANDING_FALLBACK_MS = 1000;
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
  offlineSnapshot = false,
  onKey,
  onAnswer,
  onTerminal,
  onInbox,
  onAttach,
  attach,
  onAttachRefused,
  onStop,
  searchFiles,
  listCommands,
  settings,
  onSetting,
  loadingOlder = false,
  onLoadOlder,
  agentName = "claude",
  draft: controlledDraft,
  onDraftChange,
}: ChatThreadProps) {
  const colors = useThemeColors();
  const [uncontrolledDraft, setUncontrolledDraft] = useState("");
  const draft = controlledDraft ?? uncontrolledDraft;
  const setDraft: Dispatch<SetStateAction<string>> = (next) => {
    if (controlledDraft === undefined) setUncontrolledDraft(next);
    onDraftChange?.(next);
  };
  const [caret, setCaret] = useState(0);
  /** Set once to put the caret after an inserted file, then released to the input. */
  const [selection, setSelection] = useState<{ start: number; end: number }>();
  const [found, setFound] = useState<{ query: string; files: readonly ChatFileMatch[] }>();
  const [uploading, setUploading] = useState(0);
  const [stopping, setStopping] = useState(false);
  const typed = searchFiles ? MENTION.exec(draft.slice(0, caret))?.[1] : undefined;
  const search = useEffectEvent((query: string, signal: AbortSignal) =>
    searchFiles?.(query, signal),
  );
  useEffect(() => {
    if (typed === undefined) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void search(typed, controller.signal)?.then(
        (files) => {
          if (!controller.signal.aborted) setFound({ query: typed, files });
        },
        // A failed search offers nothing; typing on searches again.
        () => undefined,
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [typed]);
  const suggestions = typed !== undefined && found?.query === typed ? found.files : [];

  const command = listCommands
    ? COMMAND_TYPED.exec(draft.slice(0, caret))?.[1]?.toLowerCase()
    : undefined;
  const [commands, setCommands] = useState<readonly ConversationCommand[]>([]);
  const listing = command !== undefined;
  const loadCommands = useEffectEvent(() => listCommands?.());
  useEffect(() => {
    if (!listing) return;
    let live = true;
    // A list that fails to load just offers nothing; typing goes on.
    void loadCommands()?.then(
      (listed) => live && setCommands(listed),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [listing]);
  const named = (match: (name: string) => boolean) =>
    commands.filter(({ name }) => match(name.toLowerCase()));
  const commandMatches =
    command === undefined
      ? []
      : [
          ...named((name) => name.startsWith(command)),
          ...named((name) => !name.startsWith(command) && name.includes(command)),
        ].slice(0, COMMAND_ROWS);

  /** A command goes in the draft so input can follow; one that opens a dialog runs at once, in the terminal. */
  function pickCommand({ name, terminal }: ConversationCommand) {
    if (terminal) {
      setDraft("");
      void onSend(`/${name}`);
      onTerminal();
      return;
    }
    const inserted = `/${name} `;
    setDraft(inserted + draft.slice(caret));
    setCaret(inserted.length);
    setSelection({ start: inserted.length, end: inserted.length });
  }

  function pick(file: ChatFileMatch) {
    const start = draft.slice(0, caret).lastIndexOf("@") + 1;
    // A folder stays open for its contents; a file ends the mention.
    const inserted = file.mention + (file.folder ? "" : " ");
    const end = start + inserted.length;
    setDraft(draft.slice(0, start) + inserted + draft.slice(caret));
    setCaret(end);
    setSelection({ start: end, end });
  }

  function track(upload: Promise<string | undefined>) {
    setUploading((count) => count + 1);
    void upload
      .then((text) => {
        if (text) setDraft((current) => (current ? `${text} ${current}` : `${text} `));
      })
      .finally(() => setUploading((count) => count - 1));
  }
  const scroll = useRef<KeyboardChatScrollViewRef>(null);
  const composerBottomInset = useChatThreadComposerBottomInset();
  const [sendingWithKeyboard, setSendingWithKeyboard] = useState(false);
  const [landed, setLanded] = useState(false);
  /** Where the current drag started, while the finger is down. */
  const dragStart = useRef<number | undefined>(undefined);
  /** Following the latest entry: true until the reader scrolls up, and again once they are back at the bottom. */
  const [following, setFollowing] = useState(true);
  const offsets = useRef(new Map<string, number>());
  /**
   * The first landing at the end waits for the room under the composer: the list applies it as a content inset a
   * frame after the first content arrives, and a scroll to the end before that stops short of it. Later changes to
   * that room keep the end in view by themselves (`keyboardLiftBehavior`).
   */
  const landing = useRef(true);
  const contentHeight = useRef(0);

  function send() {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    setFollowing(true);
    // A message that did not go out is not lost: it comes back for the user to send again or edit.
    void onSend(text).then((sent) => {
      if (!sent) setDraft((current) => current || text);
    });
    // Sent, the keyboard goes (and the input lets go of focus) so the reply has the screen. On iOS the list stays
    // lifted while it goes; either way it ends at the latest entry once the keyboard is down.
    if (Platform.OS === "ios" && KeyboardController.isVisible()) setSendingWithKeyboard(true);
    // A frame for the cleared draft to land before the keyboard chooses where the list rests.
    requestAnimationFrame(() => {
      void KeyboardController.dismiss().finally(() => {
        setSendingWithKeyboard(false);
        scroll.current?.scrollToEnd({ animated: true });
      });
    });
  }

  function onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    setFollowing(contentOffset.y + layoutMeasurement.height >= contentSize.height - EDGE);
    if (contentOffset.y < EDGE && !loadingOlder) onLoadOlder?.();
    // Dragging back toward earlier messages puts the keyboard away.
    const start = dragStart.current;
    if (
      start !== undefined &&
      contentOffset.y < start - DISMISS_DRAG &&
      KeyboardController.isVisible()
    ) {
      dragStart.current = undefined;
      void KeyboardController.dismiss();
    }
  }

  function jumpToLatest() {
    void Haptics.selectionAsync().catch(() => undefined);
    setFollowing(true);
    scroll.current?.scrollToEnd({ animated: true });
  }

  const showComposer =
    !offlineSnapshot && (status === "open" || status === "loading" || status === "notStarted");
  const listShown = status === "open";
  const jumpShown = listShown && landed && !following && entries.length > 0;
  // A list with nothing to land on (or a slow inset) shows anyway after a moment.
  useEffect(() => {
    if (!listShown || landed) return;
    const timer = setTimeout(() => setLanded(true), LANDING_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [listShown, landed]);
  const notice =
    status !== "open" && status !== "loading" ? CHAT_THREAD_NOTICES[status] : undefined;
  return (
    <ChatSurface
      footerKeyboardInset={composerBottomInset}
      footer={
        showComposer ? (
          <ChatThreadFooter
            fadeColor={colors.surfaceCanvas}
            composer={{
              draft,
              setDraft,
              selection,
              setSelection,
              onCaret: setCaret,
              agentName,
              onSend: send,
              onStop,
              stopping,
              setStopping,
              status,
              onAttachRefused,
              attach,
              track,
              onAttach,
            }}
            overlays={{
              request,
              onKey,
              onAnswer,
              onTerminal,
              onInbox,
              suggestions,
              onPick: pick,
              commandMatches,
              onPickCommand: pickCommand,
              settings,
              onSetting,
              uploading,
              jumpShown,
              onJumpToLatest: jumpToLatest,
            }}
          />
        ) : null
      }
    >
      {(layout) =>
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
              <FooterSpace layout={layout} />
            </SkeletonBlocks>
          </View>
        ) : (
          <View className="flex-1">
            <KeyboardChatScrollView
              ref={scroll}
              testID="chat-thread-messages"
              // Hidden until it has landed at the end, so the first frames do not show it scrolling there.
              style={{ opacity: landed ? 1 : 0 }}
              contentContainerClassName="grow justify-end gap-[14px] px-[16px] pt-[14px]"
              contentContainerStyle={{ paddingBottom: END_GAP }}
              // The composer floats over the list's bottom: its height, frame by frame as it grows, is room the list
              // keeps below the last entry. The list lifts with the keyboard only while the reader is at the end, as
              // the composer rises; reading earlier messages, it stays where it is. Sent with the keyboard up, the
              // list stays lifted as the keyboard goes, and then scrolls to the end itself.
              extraContentPadding={layout.footerOverlap}
              offset={layout.keyboardOffset}
              keyboardLiftBehavior={sendingWithKeyboard ? "persistent" : "whenAtEnd"}
              // RN 0.81+ drops touches in the content inset (facebook/react-native#54123), which would leave the room
              // under the last entry unscrollable while the keyboard is up.
              applyWorkaroundForContentInsetHitTestBug
              // Earlier pages arrive above what the reader is looking at; keep it in place. Only while they read
              // there: at the bottom it would hold the first message still and push a new one under the composer.
              maintainVisibleContentPosition={following ? undefined : { minIndexForVisible: 0 }}
              onScroll={onScroll}
              onScrollBeginDrag={({ nativeEvent }) => {
                dragStart.current = nativeEvent.contentOffset.y;
              }}
              onScrollEndDrag={() => {
                dragStart.current = undefined;
              }}
              scrollEventThrottle={16}
              onContentSizeChange={(_width, height) => {
                contentHeight.current = height;
                // On the next frame, once the room under the composer has caught up with the new content.
                if (following)
                  requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
              }}
              onContentInsetChange={() => {
                if (!landing.current || contentHeight.current === 0) return;
                landing.current = false;
                // The new inset reaches the native scroll view after this callback: scroll on the next frame, or the
                // end stops short by the inset and the last entry sits under the composer.
                requestAnimationFrame(() => {
                  if (following) scroll.current?.scrollToEnd({ animated: false });
                  setLanded(true);
                });
              }}
              // iOS hands the keyboard to the finger as a drag crosses it; Android keeps it until Back or a drag
              // toward earlier messages (`onScroll`). Taps reach the entries with the keyboard up, which stays.
              keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
              keyboardShouldPersistTaps="always"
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
            </KeyboardChatScrollView>
            {loadingOlder && <OlderPill />}
          </View>
        )
      }
    </ChatSurface>
  );
}
