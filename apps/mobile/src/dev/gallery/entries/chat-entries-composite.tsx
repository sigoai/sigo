// Gallery: chat composite cards and the thread surface.
import type { BotAttachment, BotDecisionCardView } from "@sigo/bots/contract";
import type { OperationApproval, OperationApprovalState } from "@sigo/terminals/contract";
import { Text, View } from "react-native";

import {
  BotDecisionCard,
  Bubble,
  CardSlot,
  OperationApprovalCard,
  RichText,
} from "../../../ui/index.ts";
import { FIXED_NOW, MESSAGES, noop, RICH_TEXT } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { botMessageGalleryEntry, botReplyGalleryEntry } from "./chat-bot-message.tsx";
import {
  GALLERY_BOT_DELIVERY,
  GALLERY_BOT_GUARDRAIL,
  GALLERY_BOT_GUARDRAIL_LONG,
  GALLERY_BOT_GUARDRAIL_OUTSIDE,
  Row,
  WithRegistry,
} from "./chat-fixtures.tsx";

const DECISION = {
  currentDeviceLabel: "iPhone",
  when: "2m",
  botName: "Iris",
  onAnswer: noop,
  onOpenBotSettings: noop,
} as const;

const PROPOSAL: BotDecisionCardView = {
  id: "proposal",
  botId: "bot-iris",
  conversationId: "bot-iris",
  kind: "question",
  status: "pending",
  version: 1,
  createdAt: 1000,
  updatedAt: 1000,
  origin: {
    conversationId: "group",
    title: "Payout export",
    speaker: "Mei",
    sourceLabel: "#eng (Telegram)",
  },
  payload: {
    title: "Make the payout export faster",
    prompt: "Proposed Task",
    answerableOn: "trusted_device",
    allowFreeText: false,
    options: [
      { key: "start", label: "Start" },
      { key: "decline", label: "Don't start" },
    ],
    proposal: {
      description:
        "The export builds the whole file before it sends anything, so it times out for merchants with many payouts. Send it in parts instead.",
      checklist: [
        "A month with 200,000 payouts downloads without a timeout",
        "The file has the same columns and order as today",
        "The export tests pass",
      ],
    },
  },
};

const PROPOSAL_FILES: readonly BotAttachment[] = [
  {
    id: "shot",
    name: "export-timeout.png",
    mediaType: "image/png",
    size: 421_888,
    kind: { type: "image", width: 1440, height: 900 },
    bytes: { state: "kept" },
    quoted: false,
  },
  {
    id: "gone",
    name: "merchants.csv",
    mediaType: "text/csv",
    size: 84_000,
    kind: { type: "file" },
    bytes: { state: "removed", reason: "by_owner" },
    quoted: false,
  },
];

export const chatCompositeEntries: readonly GalleryEntry[] = [
  botMessageGalleryEntry,
  botReplyGalleryEntry,
  {
    component: "BotDecisionCard",
    states: [
      {
        label: "platform=ios, kind=proposal, state=open",
        render: () => (
          <BotDecisionCard
            card={PROPOSAL}
            botName="Iris"
            currentDeviceLabel="iPhone"
            when="2m"
            onOpenOutside={noop}
            onAnswer={noop}
          />
        ),
      },
      {
        label: "platform=ios, kind=proposal, state=files",
        render: () => (
          <BotDecisionCard
            card={{ ...PROPOSAL, attachments: PROPOSAL_FILES }}
            botName="Iris"
            currentDeviceLabel="iPhone"
            when="2m"
            onOpenOutside={noop}
            onAnswer={noop}
          />
        ),
      },
      {
        label: "platform=ios, kind=guardrail, state=open",
        render: () => <BotDecisionCard {...DECISION} card={GALLERY_BOT_GUARDRAIL} />,
      },
      {
        label: "platform=ios, kind=guardrail, state=longText",
        render: () => <BotDecisionCard {...DECISION} card={GALLERY_BOT_GUARDRAIL_LONG} />,
      },
      {
        label: "platform=ios, kind=guardrail, state=outsideText",
        render: () => <BotDecisionCard {...DECISION} card={GALLERY_BOT_GUARDRAIL_OUTSIDE} />,
      },
      {
        label: "platform=ios, kind=delivery, state=stale",
        render: () => <BotDecisionCard {...DECISION} card={GALLERY_BOT_DELIVERY} />,
      },
      {
        label: "platform=ios, state=resolvedElsewhere",
        render: () => (
          <BotDecisionCard
            {...DECISION}
            card={{
              ...GALLERY_BOT_GUARDRAIL,
              id: "gallery-resolved",
              status: "answered",
              answeredBy: "MacBook Pro",
              answer: { decision: "approve" },
            }}
          />
        ),
      },
      {
        label: "platform=ios, state=stale",
        render: () => (
          <BotDecisionCard
            {...DECISION}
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
