import type { BotDecisionCardView } from "@sigo/bots/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { homeTasks } from "../bots/testing/home-tasks.ts";
import { iris } from "../bots/testing/iris.ts";
import { RoutineConversation } from "./routine-conversation.tsx";

test("a private Routine shows the reply and its question without the prompt or a composer", async () => {
  const scope = { botId: iris.id, conversationId: "conv_private" };
  const reply = vi.fn(() => ({
    items: [
      {
        ...scope,
        id: "msg_1",
        kind: "user_message",
        seq: 1,
        createdAt: 1,
        payloadJson: JSON.stringify({
          turnId: "turn_1",
          text: "Private instructions",
          source: { kind: "trusted_device" },
        }),
      },
      {
        ...scope,
        id: "msg_2",
        kind: "assistant_message",
        seq: 2,
        createdAt: 2,
        payloadJson: JSON.stringify({
          turnId: "turn_1",
          parts: [{ kind: "text", id: "part_1", text: "There are no new issues." }],
        }),
      },
    ],
    activeTurnJson: "",
    compactedThroughSeq: 0,
  }));
  const card: BotDecisionCardView = {
    ...scope,
    id: "card_1",
    turnId: "turn_1",
    kind: "question",
    status: "pending",
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: { title: "Follow up", prompt: "Check again?", options: [], answerableOn: "typing" },
  };
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RoutineConversation
        target={homeTasks([], reply).target}
        bot={iris}
        online
        cards={[card]}
        selection={{
          name: "Triage",
          hit: {
            ...scope,
            id: "hit_1",
            routineId: "rtn_1",
            turnId: "turn_1",
            triggerKind: "schedule",
            triggerSummary: "Weekdays",
            manual: true,
            scheduledFor: 1,
            createdAt: 1,
            finishedAt: 2,
            tainted: false,
            pushSuppressedReason: null,
            state: { kind: "reported", report: "There are no new issues." },
          },
        }}
        onShow={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("There are no new issues.")).toBeVisible();
  expect(reply).toHaveBeenCalledWith(
    expect.objectContaining({ method: "GetRoutineConversation", input: scope }),
  );
  expect(screen.getByText("Check again?")).toBeVisible();
  expect(screen.queryByText("Private instructions")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
});
