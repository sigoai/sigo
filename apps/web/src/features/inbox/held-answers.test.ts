import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createHeldAnswers, requestId, type Answer } from "./held-answers.ts";

const answer: Answer = {
  request: {
    reference: { environmentId: "mac", coreId: "core", terminalId: "t1" },
    createdAt: 1,
    turn: 2,
    blockedAt: 3,
  },
  key: "2",
  text: "No, keep it",
  whose: "fix login",
};
const id = requestId(answer.request);

function setUp(problem?: string) {
  const send = vi.fn(async (_answer: Answer) => problem);
  const onSettled = vi.fn();
  const answers = createHeldAnswers({ send, onHeld: vi.fn(), onSettled });
  return { answers, send, onSettled };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("an answer leaves its card at once and is sent once, after five seconds", async () => {
  const { answers, send } = setUp();
  answers.hold(answer);
  answers.hold(answer);
  expect(answers.store.getState().answered.has(id)).toBe(true);
  await vi.advanceTimersByTimeAsync(4_900);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(send).toHaveBeenCalledTimes(1);
  expect(answers.store.getState()).toMatchObject({ answered: new Set([id]), unsent: new Set() });
  expect(answers.undo()).toBe(false);
});

test("Undo brings the card back and sends nothing", async () => {
  const { answers, send } = setUp();
  answers.hold(answer);
  expect(answers.undo()).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(send).not.toHaveBeenCalled();
  expect(answers.store.getState()).toMatchObject({ answered: new Set(), unsent: new Set() });
});

test("an answer that did not get through brings the card back with the reason and is not sent again", async () => {
  const { answers, send, onSettled } = setUp("Not sent. Offline.");
  answers.hold(answer);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(answers.store.getState().answered.has(id)).toBe(false);
  expect(answers.store.getState().problems.get(id)).toBe("Not sent. Offline.");
  expect(onSettled).toHaveBeenCalledWith(id, answer, "Not sent. Offline.");
});

test("closing the workbench does not send what is held, and says so", async () => {
  const { answers, send, onSettled } = setUp();
  answers.hold(answer);
  answers.close();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(send).not.toHaveBeenCalled();
  expect(onSettled).toHaveBeenCalledWith(
    id,
    answer,
    'Not sent. You left before "No, keep it" was sent.',
  );
});
