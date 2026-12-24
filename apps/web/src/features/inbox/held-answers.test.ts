import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { requestKey } from "../conversations/chat-request.ts";
import { answerId, createHeldAnswers, LEAVING_MS, type Answer } from "./held-answers.ts";

const answer: Answer = {
  request: {
    reference: { environmentId: "mac", coreId: "core", terminalId: "t1" },
    createdAt: 1,
    turn: 2,
    blockedAt: 3,
  },
  question: "question A",
  said: "Claude needs your permission",
  input: { kind: "key", key: "2" },
  text: "No, keep it",
  whose: "fix login",
};
/** Asked by the same agent within the same blocked state, so Inbox reports one request for both. */
const next: Answer = { ...answer, question: "question B", text: "Yes" };
const id = answerId(answer.request, answer.question);
const nextId = answerId(next.request, next.question);

function setUp(problem?: string) {
  const send = vi.fn(async (_answer: Answer) => problem);
  const port = { send, onHeld: vi.fn(), onSending: vi.fn(), onSettled: vi.fn() };
  return { answers: createHeldAnswers(port), ...port };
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

test("an answer to one question does not answer the next one of the same request", async () => {
  const { answers, send } = setUp();
  answers.hold(answer);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(answers.store.getState().answered.has(nextId)).toBe(false);
  answers.hold(next);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(send.mock.calls.map(([sent]) => sent.question)).toEqual(["question A", "question B"]);
});

test("the next answer sends the one that is held, and only the next can be taken back", async () => {
  const { answers, send } = setUp();
  answers.hold(answer);
  answers.hold(next);
  expect(send).toHaveBeenCalledExactlyOnceWith(answer);
  expect(answers.undo(id)).toBe(false);
  expect(answers.undo()).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(answers.store.getState().answered).toEqual(new Set([id]));
});

test("Undo brings the card back and sends nothing", async () => {
  const { answers, send, onSending } = setUp();
  answers.hold(answer);
  expect(answers.undo(id)).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(send).not.toHaveBeenCalled();
  expect(onSending).not.toHaveBeenCalled();
  expect(answers.store.getState()).toMatchObject({ answered: new Set(), unsent: new Set() });
});

test("once sending has started, the notice changes and Undo does nothing", async () => {
  const { answers, send, onSending, onSettled } = setUp();
  let arrive: ((problem: undefined) => void) | undefined;
  send.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
  answers.hold(answer);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(onSending).toHaveBeenCalledExactlyOnceWith(id, answer);
  expect(answers.undo(id)).toBe(false);
  expect(onSettled).not.toHaveBeenCalled();
  expect(answers.store.getState().unsent.has(id)).toBe(true);
  arrive?.(undefined);
  await vi.advanceTimersByTimeAsync(0);
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(id, answer, undefined);
});

test("the request counts as leaving only until the computer should have noticed", async () => {
  const { answers } = setUp();
  const key = requestKey(answer.request);
  answers.hold(answer);
  expect(answers.store.getState().leaving.get(key)).toBe(answer.said);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(answers.store.getState().leaving.has(key)).toBe(true);
  await vi.advanceTimersByTimeAsync(LEAVING_MS);
  expect(answers.store.getState().leaving.has(key)).toBe(false);
});

test("an answer that did not get through brings the card back with the reason and is not sent again", async () => {
  const { answers, send, onSettled } = setUp("Not sent. Offline.");
  answers.hold(answer);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(answers.store.getState()).toMatchObject({ answered: new Set(), leaving: new Map() });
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
