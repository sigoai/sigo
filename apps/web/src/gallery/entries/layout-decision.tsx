import type { BotDecisionCardView } from "@sigo/bots/contract";

import { BotDecisionCard } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const noopGalleryAction = () => undefined;

function BotDecisionCardGallery() {
  const proposal: BotDecisionCardView = {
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
  const questionCard: BotDecisionCardView = {
    id: "card-q-1",
    botId: "bot-iris",
    conversationId: "bot-iris",
    kind: "question",
    status: "pending",
    version: 1,
    payload: {
      title: "Safari pay button unresponsive to clicks",
      prompt: "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
      options: [
        { key: "1", label: "Fix Safari only, Chrome in a separate task" },
        { key: "2", label: "Fix both together" },
        { key: "3", label: "Hold off until I check the logs" },
      ],
      allowFreeText: true,
      answerableOn: "typing",
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const guardrailCard: Extract<BotDecisionCardView, { kind: "guardrail" }> = {
    id: "card-g-1",
    botId: "bot-iris",
    conversationId: "bot-iris",
    kind: "guardrail",
    status: "pending",
    version: 1,
    payload: {
      title: "Add index to orders table",
      ruleId: "merge_main",
      ruleLabel: "Production writes need your approval",
      actionCommand: 'psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql',
      detail: "On cloud-1 · lock under 2 s expected · passed on staging",
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const longGuardrailCard = {
    ...guardrailCard,
    id: "card-g-long",
    payload: {
      title: "Approve bot_create_task",
      ruleId: "approval_required",
      ruleLabel: "Needs your approval",
      actionCommand: "Cut here.",
      fullTextRequired: true,
      fields: [
        {
          label: "Command",
          value: `psql "$PROD_DATABASE_URL" <<'SQL'\n${Array.from(
            { length: 30 },
            (_, index) =>
              `UPDATE orders SET region = 'eu-${index + 1}' WHERE shard = ${index + 1};`,
          ).join("\n")}\nSQL`,
        },
        { label: "Task title", value: "Fill in the region of old orders" },
      ],
    },
  } satisfies BotDecisionCardView;
  const errorCard: BotDecisionCardView = {
    id: "card-e-1",
    botId: "bot-iris",
    conversationId: "bot-iris",
    kind: "error",
    status: "pending",
    version: 1,
    payload: {
      title: "Codex stopped before answering",
      summary: "Codex exited with code 1 before its first reply.",
      meta: "Turn ended",
      cause: "model",
      turnId: "turn-1",
      retryItemId: "item-1",
      failureCode: "process_exit",
      agentLabel: "codex",
      outputTail: ["error: stream disconnected", "error: Codex exited (code 1)"],
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const earlierResultCard: BotDecisionCardView = {
    id: "card-d-1",
    botId: "bot-iris",
    conversationId: "bot-iris",
    kind: "delivery",
    status: "answered",
    version: 2,
    payload: { title: "Safari pay button unresponsive to clicks", prLabel: "PR #10812" },
    answer: { decision: "approve_merge" },
    answeredBy: "You",
    createdAt: 1_000,
    updatedAt: 2_000,
    settledAt: 2_000,
  };
  const resolvedElsewhereCard: BotDecisionCardView = {
    ...guardrailCard,
    id: "card-g-2",
    status: "answered",
    version: 2,
    answer: { decision: "approve" },
    answeredBy: "iPhone",
    settledAt: 2_000,
  };
  const staleCard: BotDecisionCardView = {
    ...guardrailCard,
    id: "card-g-3",
    status: "expired",
    version: 2,
    staleReason: "Stale request · migration 0312 was applied manually by someone else",
    settledAt: 2_000,
  };

  return (
    <>
      <GalleryState title="Proposed Task" code="kind=proposal state=open">
        <BotDecisionCard
          card={proposal}
          timeLabel="2m"
          botName="Iris"
          onAnswer={noopGalleryAction}
          onOpenOutside={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Question">
        <BotDecisionCard
          card={questionCard}
          timeLabel="waiting 3 min"
          onAnswer={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Guardrail">
        <BotDecisionCard
          card={guardrailCard}
          timeLabel="waiting 1 min"
          onAnswer={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Guardrail, long text" code="kind=guardrail state=longText">
        <BotDecisionCard
          card={longGuardrailCard}
          timeLabel="waiting 1 min"
          onAnswer={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Guardrail, text from outside" code="kind=guardrail state=outsideText">
        <BotDecisionCard
          card={{
            ...guardrailCard,
            id: "card-g-outside",
            payload: {
              title: "Approve MEMORY.md update",
              ruleId: "tainted_write",
              ruleLabel: "Untrusted content taint guard",
              actionCommand: "Use pnpm, never npm",
            },
          }}
          timeLabel="waiting 1 min"
          botName="Iris"
          onAnswer={noopGalleryAction}
          onOpenBotSettings={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Failed">
        <BotDecisionCard card={errorCard} botName="Iris" onAnswer={noopGalleryAction} />
      </GalleryState>
      <GalleryState title="Resolved elsewhere, Expired & a result from before Local Tasks">
        <div className="flex w-full flex-col gap-3">
          <BotDecisionCard
            card={resolvedElsewhereCard}
            currentDeviceLabel="MacBook Pro"
            timeLabel="2 min ago"
          />
          <BotDecisionCard card={staleCard} />
          <BotDecisionCard card={earlierResultCard} timeLabel="3 weeks ago" />
        </div>
      </GalleryState>
    </>
  );
}

export const layoutDecisionEntries = {
  "bot-decision-card": { covers: [BotDecisionCard], render: BotDecisionCardGallery },
} satisfies GalleryGroup;
