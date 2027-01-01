import { expect, test } from "vitest";

import {
  formatApprovalCut,
  guardrailDecisionAnswerSchema,
  guardrailDecisionPayloadSchema,
  reviewApproval,
  reviewFields,
  type GuardrailDecisionPayload,
} from "./contract.ts";

function payload(over: Partial<GuardrailDecisionPayload>): GuardrailDecisionPayload {
  return guardrailDecisionPayloadSchema.parse({
    title: "Approve bot_create_task",
    ruleId: "approval_required",
    ruleLabel: "Needs approval",
    actionCommand: "make deploy",
    ...over,
  });
}

test("a short action is ready, with every field whole", () => {
  const review = reviewApproval(
    payload({
      fields: [
        { label: "Command", value: "make deploy" },
        { label: "Task title", value: "Ship" },
      ],
    }),
  );
  expect(review).toEqual({
    state: "ready",
    fields: [
      { label: "Command", text: "make deploy", hidden: 0 },
      { label: "Task title", text: "Ship", hidden: 0 },
    ],
  });
});

test("a long command of a card is whole", () => {
  const value = `ls${"\n".repeat(40)}rm -rf ~`;
  expect(
    reviewApproval(payload({ fields: [{ label: "Command", value }], fullTextRequired: true })),
  ).toEqual({ state: "ready", fields: [{ label: "Command", text: value, hidden: 0 }] });
});

test("a long value in a list is cut with a count, and is ready only once it was opened", () => {
  const value = `echo ${"\u{1f4bb}".repeat(700)}; rm -rf ~`;
  const closed = reviewFields([{ label: "Command", value }], false);
  expect(closed.state).toBe("closed");
  expect(closed.fields[0]?.text).toBe(`echo ${"\u{1f4bb}".repeat(595)}`);
  expect(closed.fields[0]?.hidden).toBe(115);
  expect(formatApprovalCut(115)).toBe("Cut here. 115 more characters");

  expect(reviewFields([{ label: "Command", value }], true)).toEqual({
    state: "ready",
    fields: [{ label: "Command", text: value, hidden: 0 }],
  });
});

test("lines pushed out of view count as cut", () => {
  const value = `ls${"\n".repeat(40)}rm -rf ~`;
  const review = reviewFields([{ label: "Command", value }], false);
  expect(review.state).toBe("closed");
  expect(review.fields[0]?.hidden).toBe(37);
});

test("text of an older Host daemon that may be cut cannot be approved", () => {
  expect(reviewApproval(payload({ actionCommand: "a".repeat(239) })).state).toBe("ready");
  expect(reviewApproval(payload({ actionCommand: "a".repeat(240) })).state).toBe("blocked");
});

test("a request without its whole text cannot be approved", () => {
  expect(reviewApproval(payload({ fullTextRequired: true })).state).toBe("blocked");
});

test("the approval says that the full text was open", () => {
  const answer = { decision: "approve", fullTextOpened: true };
  expect(guardrailDecisionAnswerSchema.parse(answer)).toEqual(answer);
});
