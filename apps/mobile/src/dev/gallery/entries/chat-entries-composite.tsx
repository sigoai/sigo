// Gallery: chat composite cards and the thread surface.
import type { OperationApproval, OperationApprovalState } from "@sigo/terminals/contract";
import { Text, View } from "react-native";

import {
  BotDecisionCard,
  Bubble,
  CardSlot,
  ChatThread,
  OperationApprovalCard,
  RequestCard,
  RichText,
} from "../../../ui/index.ts";
import {
  CHAT_REQUEST,
  CHAT_THREAD_BLOCKS,
  CHAT_THREAD_ENTRIES,
  CHAT_THREAD_SUBAGENTS,
  CHAT_THREAD_TOOLS,
  FIXED_NOW,
  MESSAGES,
  noop,
  RICH_TEXT,
  sent,
} from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  GALLERY_BOT_DELIVERY,
  GALLERY_BOT_GUARDRAIL,
  GALLERY_BOT_GUARDRAIL_LONG,
  GALLERY_BOT_GUARDRAIL_OUTSIDE,
  REQUEST_MODES,
  Row,
  WithRegistry,
} from "./chat-fixtures.tsx";
import { ChatGalleryFrame, chatComposerAndBackgroundStates } from "./chat-thread-states.tsx";

const delivered = () => Promise.resolve(true);

export const chatCompositeEntries: readonly GalleryEntry[] = [
  {
    component: "BotDecisionCard",
    states: [
      {
        label: "platform=ios, kind=guardrail, state=open",
        render: () => (
          <BotDecisionCard
            card={GALLERY_BOT_GUARDRAIL}
            timeLabel="waiting 1 min"
            onAnswer={delivered}
            onOpenTerminal={noop}
            onReply={delivered}
          />
        ),
      },
      {
        label: "platform=ios, kind=guardrail, state=longText",
        render: () => (
          <BotDecisionCard
            card={GALLERY_BOT_GUARDRAIL_LONG}
            timeLabel="waiting 1 min"
            onAnswer={delivered}
            onOpenTerminal={noop}
            onReply={delivered}
          />
        ),
      },
      {
        label: "platform=ios, kind=guardrail, state=outsideText",
        render: () => (
          <BotDecisionCard
            card={GALLERY_BOT_GUARDRAIL_OUTSIDE}
            timeLabel="waiting 1 min"
            botName="Iris"
            onAnswer={delivered}
            onOpenBotSettings={noop}
            onReply={delivered}
          />
        ),
      },
      {
        label: "platform=ios, kind=delivery, preview=ready",
        render: () => (
          <BotDecisionCard
            card={GALLERY_BOT_DELIVERY}
            timeLabel="6 min"
            onAnswer={delivered}
            onOpenPreview={noop}
            onOpenFileDiff={noop}
            onOpenTerminal={noop}
            onReply={delivered}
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
          terminal: { terminalId: "t7", coreId: "core", environmentId: "origin" },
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
          <ChatGalleryFrame>
            <ChatThread
              entries={CHAT_THREAD_ENTRIES}
              request={{ ...CHAT_REQUEST, options }}
              onSend={sent}
              onKey={noop}
              onTerminal={noop}
              onInbox={noop}
              onAttach={noop}
            />
          </ChatGalleryFrame>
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
          <ChatGalleryFrame>
            <ChatThread
              entries={entries}
              onOpenDiff={noop}
              onAttach={noop}
              onSend={sent}
              onKey={noop}
              onTerminal={noop}
              onInbox={noop}
            />
          </ChatGalleryFrame>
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
          <ChatGalleryFrame>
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
          </ChatGalleryFrame>
        ),
      })),
      ...chatComposerAndBackgroundStates,
      {
        label: "IOSChat loadingOlder",
        render: () => (
          <ChatGalleryFrame>
            <ChatThread
              entries={CHAT_THREAD_ENTRIES}
              loadingOlder
              onSend={sent}
              onKey={noop}
              onTerminal={noop}
              onInbox={noop}
            />
          </ChatGalleryFrame>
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
];
