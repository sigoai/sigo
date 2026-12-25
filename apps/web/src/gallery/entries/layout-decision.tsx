import type { BotDecisionCardView } from "@sigo/bots/contract";

import { BotDecisionCard } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const noopGalleryAction = () => undefined;

function BotDecisionCardGallery() {
  const questionCard: BotDecisionCardView = {
    id: "card-q-1",
    botId: "bot-iris",
    taskId: "task-41",
    taskNumber: 41,
    kind: "question",
    status: "pending",
    version: 1,
    payload: {
      taskId: "task-41",
      taskNumber: 41,
      title: "Safari pay button unresponsive to clicks",
      prompt: "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
      options: [
        { key: "1", label: "Fix Safari only, Chrome in a separate task" },
        { key: "2", label: "Fix both together" },
        { key: "3", label: "Hold off until I check the logs" },
      ],
      allowFreeText: true,
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const guardrailCard: BotDecisionCardView = {
    id: "card-g-1",
    botId: "bot-iris",
    taskId: "task-43",
    taskNumber: 43,
    kind: "guardrail",
    status: "pending",
    version: 1,
    payload: {
      taskId: "task-43",
      taskNumber: 43,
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
    taskId: "task-44",
    taskNumber: 44,
    kind: "error",
    status: "pending",
    version: 1,
    payload: {
      taskId: "task-44",
      taskNumber: 44,
      title: "Upgrade vite to 7.2",
      summary: "Build fails in SSR with ERR_REQUIRE_ESM from vite-plugin-pwa 0.19.",
      meta: "Stopped after 2 retries",
      tried: [
        "Retried 2 times, same error",
        "Cleared node_modules and reinstalled, same error",
        "Pinned the plugin to 0.20-beta; type check fails",
      ],
      logRef: "task-44/build.log · line 218",
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const deliveryReadyCard: BotDecisionCardView = {
    id: "card-d-1",
    botId: "bot-iris",
    taskId: "task-41",
    taskNumber: 41,
    kind: "delivery",
    status: "pending",
    version: 1,
    payload: {
      proofId: "proof-41",
      taskId: "task-41",
      taskNumber: 41,
      title: "Safari pay button unresponsive to clicks",
      elapsedLabel: "18m elapsed",
      additions: 142,
      deletions: 38,
      summary: [
        "Trigger on pointerup instead of click, bypassing the Safari click delay",
        "Make the pay button keyboard-reachable (Enter / Space)",
        "Add two e2e tests: one for Safari, one for Chrome",
      ],
      criteria: [
        {
          id: "c1",
          text: "Safari 17: pay window opens within 300 ms of click",
          status: "verified",
          note: "e2e",
        },
        {
          id: "c2",
          text: "Chrome and Firefox behavior unchanged",
          status: "verified",
          note: "e2e",
        },
        {
          id: "c3",
          text: "VoiceOver reads the button state",
          status: "pending",
          note: "needs your check",
        },
      ],
      checks: ["Unit tests 412 passed", "e2e 18 passed", "CI passed"],
      media: [
        { id: "q1", kind: "screenshot", label: "Safari · pay page", mimeType: "image/png" },
        { id: "q2", kind: "screenshot", label: "Chrome · pay page", mimeType: "image/png" },
        {
          id: "q3",
          kind: "recording",
          label: "Recording 0:42",
          mimeType: "video/webm",
          durationLabel: "0:42",
        },
      ],
      previewState: "ready",
      previewTitle: "Live preview · pay-41",
      previewNote: "End-to-end encrypted, opens only on your trusted devices",
      files: [
        { path: "src/pay/pay-button.tsx", add: 38, del: 12, status: "modified" },
        { path: "src/pay/use-pay-click.ts", add: 64, del: 0, status: "added" },
        { path: "tests/e2e/pay-safari.spec.ts", add: 40, del: 0, status: "added" },
      ],
      totalFiles: 6,
      terminalRef: { environmentId: "env-local", coreId: "core-1", address: "t1" },
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const deliveryUnavailableCard: BotDecisionCardView = {
    ...deliveryReadyCard,
    id: "card-d-2",
    payload: {
      ...deliveryReadyCard.payload,
      previewState: "unavailable",
      previewTitle: undefined,
      previewNote: "This change only touches build scripts; no runnable web service",
    },
  };
  const deliveryAsleepCard: BotDecisionCardView = {
    ...deliveryReadyCard,
    id: "card-d-3",
    payload: {
      ...deliveryReadyCard.payload,
      previewState: "asleep",
      previewTitle: "Preview asleep",
      previewNote: "Cloud environment idle for 30 min; wakes in about 5 s",
    },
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
      <GalleryState title="Delivery (preview ready)">
        <BotDecisionCard
          card={deliveryReadyCard}
          onAnswer={noopGalleryAction}
          onOpenTerminal={noopGalleryAction}
          onOpenPreview={noopGalleryAction}
          onOpenFileDiff={noopGalleryAction}
          onOpenMedia={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Delivery (not previewable & asleep)">
        <div className="flex w-full flex-col gap-3">
          <BotDecisionCard
            card={deliveryUnavailableCard}
            onAnswer={noopGalleryAction}
            onOpenTerminal={noopGalleryAction}
            onOpenFileDiff={noopGalleryAction}
            onOpenMedia={noopGalleryAction}
          />
          <BotDecisionCard
            card={deliveryAsleepCard}
            onAnswer={noopGalleryAction}
            onOpenTerminal={noopGalleryAction}
            onWakePreview={noopGalleryAction}
            onOpenFileDiff={noopGalleryAction}
            onOpenMedia={noopGalleryAction}
          />
        </div>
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
          onOpenTerminal={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Guardrail, long text" code="kind=guardrail state=longText">
        <BotDecisionCard
          card={longGuardrailCard}
          timeLabel="waiting 1 min"
          onAnswer={noopGalleryAction}
          onOpenTerminal={noopGalleryAction}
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
        <BotDecisionCard
          card={errorCard}
          onAnswer={noopGalleryAction}
          onOpenTerminal={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Resolved elsewhere & Expired">
        <div className="flex w-full flex-col gap-3">
          <BotDecisionCard
            card={resolvedElsewhereCard}
            currentDeviceLabel="MacBook Pro"
            timeLabel="2 min ago"
          />
          <BotDecisionCard card={staleCard} onOpenTerminal={noopGalleryAction} />
        </div>
      </GalleryState>
    </>
  );
}

export const layoutDecisionEntries = {
  "bot-decision-card": { covers: [BotDecisionCard], render: BotDecisionCardGallery },
} satisfies GalleryGroup;
