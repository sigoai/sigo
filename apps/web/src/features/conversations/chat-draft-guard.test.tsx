import type { ConversationSendOutcome } from "@sigo/conversations/client";
import { useDraftGuard } from "@sigo/conversations/headless";
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

// Leaving Chat while the terminal's own unsent text stands in the way of a message.

const CONFLICT: ConversationSendOutcome = { ok: false, reason: "has_draft", draft: "typed" };

function guard() {
  const answers: ((outcome: ConversationSendOutcome) => void)[] = [];
  const onFailure = vi.fn();
  const onSent = vi.fn();
  const hook = renderHook(() =>
    useDraftGuard({
      send: () => new Promise((resolve) => answers.push(resolve)),
      onTerminal: vi.fn(),
      onFailure,
      onSent,
    }),
  );
  return { ...hook, answers, onFailure, onSent };
}

test("a conflict that arrives after Chat closed gives the message back and says why", async () => {
  const { result, unmount, answers, onFailure } = guard();
  const settled = vi.fn();
  void result.current.send("/model").then(settled);
  unmount();
  await act(async () => answers[0]!(CONFLICT));
  expect(settled).toHaveBeenCalledExactlyOnceWith(false);
  expect(onFailure).toHaveBeenCalledExactlyOnceWith("has_draft");
});

test("closing Chat while the message replaces the draft waits for that answer", async () => {
  const { result, unmount, answers, onSent } = guard();
  const settled = vi.fn();
  void result.current.send("hello").then(settled);
  await act(async () => answers[0]!(CONFLICT));
  act(() => void result.current.replace());
  unmount();
  await act(async () => undefined);
  expect(settled).not.toHaveBeenCalled();
  await act(async () => answers[1]!("sent"));
  expect(settled).toHaveBeenCalledExactlyOnceWith(true);
  expect(onSent).toHaveBeenCalledOnce();
});
