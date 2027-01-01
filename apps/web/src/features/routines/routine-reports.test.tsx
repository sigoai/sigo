import { createBotConversationStore } from "@sigo/bots/client";
import { noOutgoing } from "@sigo/bots/testing";
import type { RoutineHit } from "@sigo/routines/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { BotChatTimeline } from "../bots/bot-chat-timeline.tsx";
import { fieldWith } from "../bots/testing/chat-bottom.ts";
import { homeTasks } from "../bots/testing/home-tasks.ts";
import { iris } from "../bots/testing/iris.ts";

test("Main links just the report first line in time order, skipping quiet hits", () => {
  const hit: RoutineHit = {
    id: "hit_1",
    routineId: "rtn_1",
    botId: iris.id,
    turnId: "turn_1",
    conversationId: "conv_1",
    triggerKind: "schedule",
    triggerSummary: "Every morning",
    manual: false,
    tainted: false,
    pushSuppressedReason: null,
    createdAt: 4,
    scheduledFor: 1,
    finishedAt: 7,
    state: { kind: "reported", report: "Two changes.\nPrivate details." },
  };
  const open = vi.fn();
  const message = {
    kind: "user_message" as const,
    botId: iris.id,
    conversationId: iris.id,
    turnId: "t1",
    source: { kind: "trusted_device" as const },
  };
  render(
    <BotChatTimeline
      outgoing={noOutgoing}
      waiting={fieldWith("")}
      onRetryCard={vi.fn()}
      onOpenTask={() => undefined}
      timelineRef={{ current: null }}
      items={[
        { ...message, id: "m1", seq: 1, createdAt: 3, text: "Before" },
        { ...message, id: "m2", seq: 2, createdAt: 5, text: "After" },
      ]}
      routines={{
        now: 5,
        conversations: [
          { hit, name: "Digest" },
          { hit: { ...hit, id: "quiet", state: { kind: "nothingToReport" } }, name: "Quiet" },
        ],
        open,
      }}
      bot={iris}
      cardsById={new Map()}
      memory={{ documents: [], onOpen: vi.fn(), onUndo: undefined }}
      activeTurn={null}
      taskCards={null}
      conversation={createBotConversationStore(iris.id)}
      environmentId={iris.environmentId}
      reach={{ target: homeTasks().target, online: true, computerName: "Mac mini" }}
      hasEarlierMessages={false}
      loadingEarlier={false}
      onLoadEarlier={vi.fn()}
      onOpenOutside={vi.fn()}
      onChangeModel={vi.fn()}
    />,
  );
  const row = screen.getByRole("button", { name: /Digest.*Two changes/ });
  expect(
    screen.getByText("Before").compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    screen.getByText("After").compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING,
  ).toBeTruthy();
  expect(screen.queryByText(/Private details|Quiet/)).toBeNull();
  fireEvent.click(row);
  expect(open).toHaveBeenCalledWith({ hit, name: "Digest" });
});
