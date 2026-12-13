// Gallery: chat composite components. Messages, timestamps, and reactions come from fixed fixtures.
import type { BotDecisionCardView } from "@sigo/bots/contract";
import type { OperationApproval, OperationApprovalState } from "@sigo/terminals/contract";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import {
  BotDecisionCard,
  Bubble,
  CardSlot,
  ChatCardRegistryProvider,
  ChatComposer,
  ChatThreadComposer,
  ChatThreadComposerAttach,
  ChatSurface,
  ChatThread,
  DateDivider,
  GlassIconButton,
  MessageActions,
  MessageRow,
  OperationApprovalCard,
  ReactionBar,
  ReplyPreview,
  ReplyQuote,
  RequestCard,
  RichText,
  TerminalKeyBar,
  TriggerPicker,
  type ChatAction,
  type ChatCardRegistry,
  type ChatMessageView,
} from "../../../ui/index.ts";
import {
  CHAT_REQUEST,
  CHAT_REQUEST_OPTIONS,
  CHAT_THREAD_BLOCKS,
  CHAT_THREAD_ENTRIES,
  CHAT_THREAD_SUBAGENTS,
  CHAT_THREAD_TOOLS,
  FIXED_NOW,
  MESSAGES,
  noop,
  REACTIONS,
  REMOVED_REPLY_REF,
  REPLY_REF,
  REQUEST_TEXT,
  RICH_TEXT,
  sent,
  TIME_MARK_EARLIER,
  TIME_MARK_TODAY,
  TRIGGER_OPTIONS,
} from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const ACTIONS: readonly ChatAction[] = ["copy", "reply", "react", "remove"];

/** Card renderers are registered by the shell; Gallery registers a minimal request card reading fixture copy. */
const REGISTRY: ChatCardRegistry = {
  renderers: {
    request: () => (
      <View className="rounded-card bg-surface-card p-3">
        <Text className="text-body text-fg">{REQUEST_TEXT}</Text>
      </View>
    ),
  },
  fallback: (kind) => <Text className="text-caption text-fg-muted">{`Unknown card: ${kind}`}</Text>,
};

function WithRegistry({ children }: { children: ReactNode }) {
  return <ChatCardRegistryProvider registry={REGISTRY}>{children}</ChatCardRegistryProvider>;
}

function Row({ message, mine }: { message: ChatMessageView; mine: boolean }) {
  return (
    <WithRegistry>
      <MessageRow message={message} mine={mine} actions={ACTIONS} onAction={noop} onReact={noop} />
    </WithRegistry>
  );
}

function ComposerDemo({
  busy,
  initial,
  locked,
  sending,
  ready = true,
  statusLabel,
}: {
  busy: boolean;
  initial: string;
  locked?: boolean;
  sending?: boolean;
  ready?: boolean;
  statusLabel?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <ChatComposer
      value={value}
      onChangeText={setValue}
      placeholder="Reply to claude"
      onSend={() => setValue("")}
      onStop={noop}
      busy={busy}
      ready={ready}
      sendLabel="Send"
      stopLabel="Stop"
      placement="inline"
      testID="gallery-composer"
      {...(locked === true && { locked })}
      {...(sending === true && { sending })}
      {...(statusLabel !== undefined && { statusLabel })}
    />
  );
}

function ThreadComposerDemo({
  initial,
  stoppable = false,
  sending = false,
  ready = true,
}: {
  initial: string;
  stoppable?: boolean;
  sending?: boolean;
  ready?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <ChatThreadComposer
      value={value}
      onChangeText={setValue}
      placeholder="Message claude"
      onSend={() => setValue("")}
      onStop={stoppable && value === "" ? noop : undefined}
      stopLabel="Stop"
      ready={ready}
      sending={sending}
      sendingLabel="Uploading image"
      leading={
        <ChatThreadComposerAttach
          testID="gallery-thread-composer-attach"
          label="Attach image or paste screenshot"
          onPress={noop}
        />
      }
      testID="gallery-thread-composer"
    />
  );
}

function ComposerAttachmentDemo() {
  const [value, setValue] = useState("");
  return (
    <ChatComposer
      value={value}
      onChangeText={setValue}
      placeholder="Reply to claude"
      onSend={noop}
      onStop={noop}
      busy={false}
      ready
      allowEmptySend
      attachment={{
        fileName: "screenshot.png",
        detail: "1.2 MB",
        note: "Attachment exceeds size limit",
        invalid: true,
        onRemove: noop,
      }}
      onPickUpload={{ label: "Add attachment", onPress: noop }}
      sendLabel="Send"
      stopLabel="Stop"
      placement="inline"
      testID="gallery-composer-attachment"
    />
  );
}

function TerminalComposerDemo() {
  const [value, setValue] = useState("Continue");
  const [way, setWay] = useState<"messageBox" | "directTyping">("messageBox");
  return (
    <ChatComposer
      value={value}
      onChangeText={setValue}
      placeholder="Message"
      onSend={noop}
      onStop={noop}
      busy={false}
      ready
      allowEmptySend
      returnSends
      leadingAction={
        <GlassIconButton name="clipboard-outline" accessibilityLabel="Paste" onPress={noop} />
      }
      inputHidden={way === "directTyping"}
      sendOptions={[
        {
          label: "Insert without Enter",
          detail: "Then type in terminal",
          onPress: () => {
            setValue("");
            setWay("directTyping");
          },
        },
      ]}
      history={{
        label: "History",
        listLabel: "Recent sends to this pane",
        load: () => ["Wait, I'll test Android tonight", "Run pnpm check:affected", "/compact"],
        onChoose: setValue,
      }}
      footer={
        <TerminalKeyBar
          onKeys={noop}
          inputSwitch={{
            way,
            onPress: () =>
              setWay((current) => (current === "messageBox" ? "directTyping" : "messageBox")),
          }}
        />
      }
      sendLabel="Send"
      stopLabel="Stop"
      placement="inline"
      testID="gallery-composer-terminal"
    />
  );
}

const REQUEST_MODES = [
  { mode: "keys", options: undefined },
  { mode: "options", options: CHAT_REQUEST_OPTIONS },
] as const;

const GALLERY_BOT_GUARDRAIL: BotDecisionCardView = {
  id: "gallery-guardrail",
  botId: "bot-iris",
  taskId: "task-43",
  taskNumber: 43,
  kind: "guardrail",
  status: "pending",
  version: 1,
  createdAt: FIXED_NOW - 60_000,
  updatedAt: FIXED_NOW - 60_000,
  payload: {
    title: "Add index to orders table",
    ruleId: "prod_db",
    ruleLabel: "Production writes need your approval",
    actionCommand: 'psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql',
    detail: "On cloud-1 · lock under 2 s expected · passed on staging",
  },
};

const GALLERY_BOT_DELIVERY: BotDecisionCardView = {
  id: "gallery-delivery",
  botId: "bot-iris",
  taskId: "task-41",
  taskNumber: 41,
  kind: "delivery",
  status: "pending",
  version: 1,
  createdAt: FIXED_NOW - 360_000,
  updatedAt: FIXED_NOW - 60_000,
  payload: {
    title: "Safari payment button unresponsive",
    proofId: "proof-41",
    summary: ["Fixed pointer handler on iOS Safari checkout button."],
    criteria: [{ id: "c1", text: "Checkout button responds on iOS Safari", status: "verified" }],
    checks: ["CI passed"],
    previewState: "ready",
    previewTitle: "Live preview · pay page",
    files: [{ path: "src/pay/pay-button.tsx", add: 38, del: 12 }],
    additions: 38,
    deletions: 12,
    totalFiles: 1,
  },
};

export const chatEntries: readonly GalleryEntry[] = [
  {
    component: "BotDecisionCard",
    states: [
      {
        label: "platform=ios, kind=guardrail, state=open",
        render: () => (
          <BotDecisionCard
            card={GALLERY_BOT_GUARDRAIL}
            timeLabel="waiting 1 min"
            onAnswer={noop}
            onOpenTerminal={noop}
            onReply={noop}
          />
        ),
      },
      {
        label: "platform=ios, kind=delivery, preview=ready",
        render: () => (
          <BotDecisionCard
            card={GALLERY_BOT_DELIVERY}
            timeLabel="6 min"
            onAnswer={noop}
            onOpenPreview={noop}
            onOpenFileDiff={noop}
            onOpenTerminal={noop}
            onReply={noop}
          />
        ),
      },
      {
        label: "platform=ios, state=resolvedElsewhere",
        render: () => (
          <BotDecisionCard
            card={{
              ...GALLERY_BOT_GUARDRAIL,
              id: "gallery-resolved",
              status: "answered",
              answeredBy: "MacBook Pro",
              answer: { decision: "approve" },
            }}
            currentDeviceLabel="iPhone"
            timeLabel="2 min ago"
          />
        ),
      },
      {
        label: "platform=ios, state=stale",
        render: () => (
          <BotDecisionCard
            card={{
              ...GALLERY_BOT_GUARDRAIL,
              id: "gallery-stale",
              status: "expired",
              staleReason: "Expired · task canceled",
            }}
          />
        ),
      },
    ],
  },
  {
    component: "OperationApprovalCard",
    states: (
      [
        { mode: "approval", settled: false, state: "pending" },
        { mode: "approval", settled: true, state: "approved" },
        { mode: "approval-expired", settled: false, state: "expired" },
        { mode: "approval-unavailable", settled: false, state: "unavailable" },
      ] as const
    ).map(({ mode, settled, state }) => ({
      label: `platform=ios, requestMode=${mode}, settled=${settled}`,
      render: () => {
        const approval: OperationApproval = {
          id: "3aa1cb2d-dae6-4174-a6f6-62fd60bd7d32",
          agent: "Claude Code",
          origin: "MacBook Pro",
          target: "Build Server",
          action: "Restart Computer service",
          terminal: { address: "t7", coreId: "core", environmentId: "origin" },
          createdAt: FIXED_NOW,
          expiresAt: FIXED_NOW + 120_000,
          state: state satisfies OperationApprovalState,
          ...(settled && { decidedBy: "iPhone" }),
        };
        return <OperationApprovalCard approval={approval} onDecision={async () => approval} />;
      },
    })),
  },
  {
    component: "RequestCard",
    states: [
      ...REQUEST_MODES.map(({ mode, options }) => ({
        label: `platform=ios, requestMode=${mode}`,
        render: () => (
          <RequestCard
            {...CHAT_REQUEST}
            options={options}
            onKey={noop}
            onTerminal={noop}
            onInbox={noop}
          />
        ),
      })),
      {
        label: "Only request, just started waiting (others=0)",
        render: () => (
          <RequestCard
            {...CHAT_REQUEST}
            waitedSince={CHAT_REQUEST.now}
            others={0}
            onKey={noop}
            onTerminal={noop}
            onInbox={noop}
          />
        ),
      },
    ],
  },
  {
    component: "ChatThread",
    states: [
      ...REQUEST_MODES.map(({ mode, options }) => ({
        label: `IOSChat requestMode=${mode}`,
        render: () => (
          <View className="h-[720px]">
            <ChatThread
              entries={CHAT_THREAD_ENTRIES}
              request={{ ...CHAT_REQUEST, options }}
              onSend={sent}
              onKey={noop}
              onTerminal={noop}
              onInbox={noop}
              onAttach={noop}
            />
          </View>
        ),
      })),
      ...(
        [
          ["scene=tools", CHAT_THREAD_TOOLS],
          ["scene=subagents", CHAT_THREAD_SUBAGENTS],
          ["scene=blocks", CHAT_THREAD_BLOCKS],
        ] as const
      ).map(([scene, entries]) => ({
        label: `IOSChat ${scene}`,
        render: () => (
          <View className="h-[720px]">
            <ChatThread
              entries={entries}
              onSend={sent}
              onKey={noop}
              onTerminal={noop}
              onInbox={noop}
            />
          </View>
        ),
      })),
      ...(
        [
          ["loading", undefined],
          ["notStarted", undefined],
          [
            "unavailable",
            "This version of the agent is not supported by this version of Sigo. The terminal view still works.",
          ],
          ["error", undefined],
        ] as const
      ).map(([status, detail]) => ({
        label: `IOSChat status=${status}`,
        render: () => (
          <View className="h-[520px]">
            <ChatThread
              entries={[]}
              status={status}
              statusDetail={detail}
              onRetry={noop}
              onSend={sent}
              onKey={noop}
              onTerminal={noop}
              onInbox={noop}
            />
          </View>
        ),
      })),
      {
        label: "IOSChat loadingOlder",
        render: () => (
          <View className="h-[520px]">
            <ChatThread
              entries={CHAT_THREAD_ENTRIES}
              loadingOlder
              onSend={sent}
              onKey={noop}
              onTerminal={noop}
              onInbox={noop}
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "Bubble",
    states: [
      {
        label: "mine / theirs / dimmed / italic",
        render: () => (
          <View className="gap-2">
            <Bubble mine>
              <Text className="text-body text-fg-on-primary">My message</Text>
            </Bubble>
            <Bubble mine={false}>
              <Text className="text-body text-fg">Their message</Text>
            </Bubble>
            <Bubble mine={false} dimmed italic>
              <Text className="text-body text-fg-muted">Message removed</Text>
            </Bubble>
          </View>
        ),
      },
    ],
  },
  {
    component: "RichText",
    states: [
      {
        label: "Heading / bold / link / list / table",
        render: () => <RichText text={RICH_TEXT} onOpenEntity={noop} />,
      },
    ],
  },
  {
    component: "MessageRow",
    states: [
      { label: "Theirs + reactions", render: () => <Row message={MESSAGES.theirs} mine={false} /> },
      { label: "Mine + quote", render: () => <Row message={MESSAGES.mine} mine /> },
      { label: "Rich text", render: () => <Row message={MESSAGES.rich} mine={false} /> },
      { label: "status=sending", render: () => <Row message={MESSAGES.sending} mine /> },
      { label: "status=failed", render: () => <Row message={MESSAGES.failed} mine /> },
      {
        label: "status=streaming + edited",
        render: () => <Row message={MESSAGES.streaming} mine={false} />,
      },
      { label: "removed", render: () => <Row message={MESSAGES.removed} mine={false} /> },
      { label: "Card content", render: () => <Row message={MESSAGES.card} mine={false} /> },
    ],
  },
  {
    component: "ChatCardRegistryProvider",
    states: [
      {
        label: "Registered request card",
        render: () => (
          <WithRegistry>
            <CardSlot kind="request" payload={null} />
          </WithRegistry>
        ),
      },
    ],
  },
  {
    component: "CardSlot",
    states: [
      {
        label: "Registered / fallback",
        render: () => (
          <WithRegistry>
            <View className="gap-2">
              <CardSlot kind="request" payload={null} />
              <CardSlot kind="unknown" payload={null} />
            </View>
          </WithRegistry>
        ),
      },
    ],
  },
  {
    component: "DateDivider",
    states: [
      { label: "Today", render: () => <DateDivider mark={TIME_MARK_TODAY} now={FIXED_NOW} /> },
      {
        label: "With date",
        render: () => <DateDivider mark={TIME_MARK_EARLIER} now={FIXED_NOW} />,
      },
    ],
  },
  {
    component: "ReactionBar",
    states: [
      {
        label: "Interactive",
        render: () => <ReactionBar reactions={REACTIONS} readOnly={false} onReact={noop} />,
      },
      {
        label: "Non-interactive",
        render: () => <ReactionBar reactions={REACTIONS} readOnly onReact={noop} />,
      },
    ],
  },
  {
    component: "ReplyQuote",
    states: [
      { label: "Original", render: () => <ReplyQuote reply={REPLY_REF} mine={false} /> },
      {
        label: "Deleted original",
        render: () => (
          <ReplyQuote reply={REMOVED_REPLY_REF} mine unavailableLabel="Original message deleted" />
        ),
      },
    ],
  },
  {
    component: "ReplyPreview",
    states: [
      {
        label: "Replying",
        render: () => (
          <ReplyPreview
            authorName="claude"
            excerpt={REPLY_REF.excerpt}
            label="Reply"
            onCancel={noop}
          />
        ),
      },
    ],
  },
  {
    component: "MessageActions",
    states: [
      {
        label: "Actions + quick reactions",
        render: () => (
          <MessageActions
            actions={ACTIONS}
            reactions={REACTIONS}
            quickReactions={["👍", "🎉", "👀"]}
            labels={{ remove: "Delete" }}
            onAction={noop}
            onReact={noop}
            onClose={noop}
          />
        ),
      },
    ],
  },
  {
    component: "TriggerPicker",
    states: [
      {
        label: "Selected / disabled",
        render: () => (
          <TriggerPicker
            testID="gallery-trigger"
            title="Assign to"
            options={TRIGGER_OPTIONS}
            onPick={noop}
          />
        ),
      },
      {
        label: "Loading",
        render: () => (
          <TriggerPicker testID="gallery-trigger-loading" options={[]} loading onPick={noop} />
        ),
      },
      {
        label: "Empty",
        render: () => (
          <TriggerPicker
            testID="gallery-trigger-empty"
            options={[]}
            emptyText="No available agents."
            onPick={noop}
          />
        ),
      },
    ],
  },
  {
    component: "ChatComposer",
    states: [
      { label: "Empty", render: () => <ComposerDemo busy={false} initial="" /> },
      { label: "With draft", render: () => <ComposerDemo busy={false} initial="Continue" /> },
      { label: "busy (stoppable)", render: () => <ComposerDemo busy initial="" /> },
      { label: "locked", render: () => <ComposerDemo busy={false} initial="" locked /> },
      { label: "Invalid attachment", render: () => <ComposerAttachmentDemo /> },
      { label: "Terminal key toggle + key bar", render: () => <TerminalComposerDemo /> },
      { label: "Sending", render: () => <ComposerDemo busy={false} initial="Continue" sending /> },
      {
        label: "Disconnected draft (Unsent)",
        render: () => <ComposerDemo busy={false} initial="1" ready={false} statusLabel="Unsent" />,
      },
    ],
  },
  {
    component: "ChatThreadComposer",
    states: [
      { label: "Empty", render: () => <ThreadComposerDemo initial="" /> },
      { label: "One line", render: () => <ThreadComposerDemo initial="Run the tests" /> },
      {
        label: "Expanded (lines above the toolbar)",
        render: () => (
          <ThreadComposerDemo
            initial={"Run the tests in apps/mobile\nthen fix what fails and summarize the changes"}
          />
        ),
      },
      { label: "Stop (agent working)", render: () => <ThreadComposerDemo initial="" stoppable /> },
      { label: "Uploading", render: () => <ThreadComposerDemo initial="Look at this" sending /> },
      { label: "Not ready", render: () => <ThreadComposerDemo initial="Hello" ready={false} /> },
    ],
  },
  {
    component: "ChatThreadComposerAttach",
    states: [
      {
        label: "Attach",
        render: () => (
          <ChatThreadComposerAttach testID="gallery-attach" label="Attach" onPress={noop} />
        ),
      },
      {
        label: "Paste",
        render: () => (
          <ChatThreadComposerAttach
            testID="gallery-attach-paste"
            label="Paste"
            icon="clipboard-outline"
            onPress={noop}
          />
        ),
      },
      {
        label: "Refused (agent takes no images)",
        render: () => (
          <ChatThreadComposerAttach
            testID="gallery-attach-refused"
            label="Attach"
            onPress={noop}
            refused
          />
        ),
      },
    ],
  },
  {
    component: "ChatSurface",
    states: [
      {
        label: "Messages + bottom composer",
        render: () => (
          <View className="h-[320px]">
            <WithRegistry>
              <ChatSurface footer={<ComposerDemo busy={false} initial="" />}>
                {() => (
                  <View className="gap-2 p-2">
                    <MessageRow
                      message={MESSAGES.theirs}
                      mine={false}
                      actions={ACTIONS}
                      onAction={noop}
                      onReact={noop}
                    />
                    <MessageRow
                      message={MESSAGES.mine}
                      mine
                      actions={ACTIONS}
                      onAction={noop}
                      onReact={noop}
                    />
                  </View>
                )}
              </ChatSurface>
            </WithRegistry>
          </View>
        ),
      },
    ],
  },
];
