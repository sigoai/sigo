// The menu of a held row in Terminals and in Search (IOSQuickReply): the end of the terminal, which opens it, then the
// answers in the agent's own words, or `Open chat` where they cannot be read (rule A4), then what does no harm. An answer
// can be taken back for five seconds. A request that was handled meanwhile shows as Stale request (IOSStateStale).
import type { ChatAnswer } from "@sigo/conversations/client";
import { useChat } from "@sigo/conversations/headless";
import { useAccountInbox } from "@sigo/environment/headless";
import { terminalPreviewKey, type InboxEntry, type InboxRequest } from "@sigo/terminals/contract";
import { useState } from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { compactElapsed } from "../account/pane-geometry.ts";
import { useTerminalPreviews } from "../account/use-terminal-previews.ts";
import { chatClientFor } from "../chat-client.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { chooseTerminalView } from "../storage/preferences-storage.ts";
import { Callout, SkeletonList, StateMark } from "../ui/index.ts";
import type { AccountInboxFeed } from "./account-inbox-feed.ts";
import { isOffline } from "./inbox-view.ts";
import { HeldMenu, MenuRow, type QuickReplyActions } from "./quick-reply-menu.tsx";
import { quickReplyStyles as styles } from "./quick-reply-styles.ts";
import { HeldAnswer } from "./quick-reply-undo.tsx";
import { StaleRequestPanel } from "./stale-request.tsx";
import { useRequestPreview } from "./use-request-preview.ts";
import { useWaitingChat } from "./waiting-answer.tsx";

/** An option with more letters than this makes the menu as wide as the page. */
const LONG_OPTION = 28;

interface QuickReplyProps extends QuickReplyActions {
  readonly feed: AccountInboxFeed;
  /** What it waits for; left out for an agent that waits for nothing. */
  readonly request?: InboxRequest | undefined;
  readonly now: number;
}

/** Give it a `key` for each request: an answer that is still held leaves when the next menu takes its place. */
export function QuickReply({ request, ...props }: QuickReplyProps) {
  return request ? <Asking request={request} {...props} /> : <Resting {...props} />;
}

/** Whether its computer answers, and why not. */
function useReach(feed: AccountInboxFeed, entry: InboxEntry) {
  const { environmentId } = entry.reference;
  const inbox = useAccountInbox(feed).find(({ computer }) => computer.id === environmentId);
  return { online: inbox !== undefined && !isOffline(inbox), refused: inbox?.refused };
}

function Asking({ request, ...props }: QuickReplyProps & { readonly request: InboxRequest }) {
  const { service, feed, entry, computerName, now, onClose, onOpenTerminal } = props;
  const { reference } = entry;
  const colors = useThemeColors();
  const { online, refused } = useReach(feed, entry);
  const { view, reload } = useRequestPreview(service, request, online);
  const waiting = useWaitingChat(service, reference, online && view.kind !== "stale");
  const { answering, known, answered } = waiting;
  const [held, setHeld] = useState<{
    readonly requestId: string;
    readonly answer: ChatAnswer;
    readonly label: string;
  }>();
  const [problem, setProblem] = useState("");
  // The menu shows one question's answers; what has to be ticked or asked in turn is answered in the chat.
  const question =
    waiting.request && answering.count === 1 && !answering.question?.several
      ? answering.question
      : undefined;

  if (held) {
    const chat = chatClientFor(relayConnectionFor(service, reference.environmentId)).terminal(
      reference,
    );
    return (
      <HeldAnswer
        answer={held.label}
        title={entry.title}
        onUndo={() => setHeld(undefined)}
        onSend={async (gone) => {
          const refusal = await chat.answer(held.requestId, [held.answer]);
          if (gone) return;
          if (!refusal) return onClose();
          setProblem(refusal.text);
          setHeld(undefined);
        }}
      />
    );
  }

  if (online && view.kind === "stale")
    return (
      <Modal visible animationType="slide" onRequestClose={onClose}>
        <SafeAreaView style={[styles.fill, { backgroundColor: colors.surfaceCanvas }]}>
          <StaleRequestPanel
            stale={view.stale}
            message={entry.message}
            askedAt={request.blockedAt}
            computerName={computerName}
            cwd={entry.cwd}
            now={now}
            onOpenTerminal={onOpenTerminal}
            onBack={onClose}
          />
        </SafeAreaView>
      </Modal>
    );

  return (
    <HeldMenu
      {...props}
      online={online}
      wide={question?.options.some(({ label }) => label.length > LONG_OPTION) === true}
      right={
        <Text className="text-label tabular-nums text-fg-muted">
          {compactElapsed(request.blockedAt, now)}
        </Text>
      }
      end={online && view.kind === "current" ? view.tail : undefined}
      note={
        !online ? (
          <Callout tone="warning" alert>
            {refused ?? "Connection to this computer was lost. You can reply once reconnected."}
          </Callout>
        ) : view.kind === "loading" ? (
          <SkeletonList
            count={1}
            accessibilityLabel="Verifying request"
            itemClassName="h-[120px] w-full rounded-card"
          />
        ) : view.kind === "failed" ? (
          <Callout
            tone="destructive"
            alert
            action={{ label: "Retry", onPress: reload }}
            testID="quick-reply-failed"
          >
            Could not reach this computer. Nothing was sent.
          </Callout>
        ) : problem === "" ? undefined : (
          <Callout tone="destructive" alert testID="quick-reply-problem">
            {problem}
          </Callout>
        )
      }
      first={
        question ? (
          <View accessibilityLabel="Options" testID="quick-reply-options">
            {question.options.map(({ id, label }) => (
              <MenuRow
                key={id}
                testID={`quick-reply-option-${id}`}
                label={label}
                strong
                disabled={!answering.ready}
                onPress={() => {
                  setProblem("");
                  if (waiting.request)
                    setHeld({
                      requestId: waiting.request.id,
                      answer: { questionId: question.id, optionIds: [id] },
                      label,
                    });
                }}
              />
            ))}
            <View
              className="mx-[18px] my-[6px] bg-line-hair"
              style={{ height: StyleSheet.hairlineWidth }}
            />
          </View>
        ) : (
          online &&
          known &&
          !answered && (
            <MenuRow
              testID="quick-reply-open-chat"
              label="Open chat"
              icon="chatbubble-outline"
              onPress={() => {
                chooseTerminalView(reference, "chat");
                onOpenTerminal();
              }}
            />
          )
        )
      }
    />
  );
}

/** An agent that works or has finished: what it does now, and `Stop` while it works. */
function Resting(props: Omit<QuickReplyProps, "request">) {
  const { service, feed, entry, now, onClose } = props;
  const { reference } = entry;
  const { online, refused } = useReach(feed, entry);
  const environment = relayConnectionFor(service, reference.environmentId);
  const { previews } = useTerminalPreviews(environment, [reference], online);
  const text = previews[terminalPreviewKey(reference.coreId, reference.terminalId)];
  const chat = chatClientFor(environment).terminal(reference);
  const { state } = useChat(online ? chat : undefined, online ? 0 : undefined);
  const [problem, setProblem] = useState("");
  const works = entry.group === "active";
  return (
    <HeldMenu
      {...props}
      online={online}
      right={
        works && online ? (
          <StateMark state="working" />
        ) : (
          <Text className="text-label tabular-nums text-fg-muted">
            {compactElapsed(entry.since, now)}
          </Text>
        )
      }
      end={online ? text?.trimEnd().split("\n") : undefined}
      note={
        !online ? (
          <Callout tone="warning" alert>
            {refused ?? "Connection to this computer was lost."}
          </Callout>
        ) : problem === "" ? undefined : (
          <Callout tone="destructive" alert testID="quick-reply-problem">
            {problem}
          </Callout>
        )
      }
      last={
        online &&
        state?.mayType === true &&
        state.status?.phase.case === "working" && (
          <MenuRow
            testID="quick-reply-stop"
            label="Stop"
            icon="stop-outline"
            onPress={() => {
              void chat.stop().then((refusal) => {
                if (refusal) setProblem(refusal.text);
                else onClose();
              });
            }}
          />
        )
      }
    />
  );
}
