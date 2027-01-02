import { expect, test } from "vitest";

import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import { decisionCardLine, turnErrorWords } from "./decision-card-view.ts";

const approval = {
  id: "card_1",
  botId: "bot_1",
  kind: "guardrail",
  status: "answered",
  version: 2,
  payload: { title: "Merge", ruleId: "merge_main", ruleLabel: "Merge", actionCommand: "git merge" },
  answer: { decision: "approve" },
  answeredBy: "iPhone",
  createdAt: 1000,
  updatedAt: 2000,
} satisfies BotDecisionCardView;

test("a settled card is one line, and an answer from elsewhere says from where", () => {
  expect(decisionCardLine(approval, "2m", "iPhone")).toEqual({ result: "Approved", note: "2m" });
  expect(decisionCardLine(approval, "2m", "MacBook Pro")).toEqual({
    result: "Approved",
    note: "Answered on iPhone \u00b7 2m",
  });
  expect(
    decisionCardLine({ ...approval, answer: { decision: "reject", note: "No" } }, "2m", "iPhone")
      ?.result,
  ).toBe("Declined");
});

test("a card that waits has no line yet", () => {
  const { answer: _answer, answeredBy: _by, ...open } = approval;
  expect(decisionCardLine({ ...open, status: "pending" }, "2m", "iPhone")).toBeUndefined();
});

test("a turn is only sent again when there is a message to send", () => {
  const steps = (retryItemId?: string) =>
    turnErrorWords(
      {
        title: "No answer",
        cause: "model",
        summary: "DeepSeek did not answer.",
        ...(retryItemId !== undefined && { retryItemId }),
      },
      "Iris",
    );
  expect(steps("item_1").steps.map(({ label }) => label)).toEqual(["Retry", "Use another model"]);
  expect(steps("item_1").text).toBe("DeepSeek did not answer. Retry sends your message again.");
  // A turn of a Routine has no message of the person.
  expect(steps().steps.map(({ label }) => label)).toEqual(["Use another model", "Dismiss"]);
  expect(steps().text).toBe("DeepSeek did not answer.");
});

test("a full conversation is tried again or started fresh, and another model is no way out", () => {
  const words = turnErrorWords(
    {
      title: "This conversation is full",
      cause: "context_full",
      summary: "Iris could not sum up the older messages.",
      retryItemId: "item_1",
    },
    "Iris",
  );
  expect(words.title).toBe("This conversation is full");
  expect(words.text).toBe("Iris could not sum up the older messages.");
  expect(words.steps).toEqual([
    { label: "Try again", answer: { decision: "retry" } },
    { label: "Start fresh\u2026", opens: "fresh_start" },
  ]);
});
