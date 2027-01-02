import type { WaitingMessages, WaitingOutcome } from "@sigo/bots/contract";
import { useWaitingMessages } from "@sigo/bots/headless";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

/** Two messages that wait on a computer that answers when the test says so. */
function field(over: Partial<WaitingMessages>) {
  const done = vi.fn(async (): Promise<WaitingOutcome> => "done");
  const release = vi.fn();
  const onProblem = vi.fn();
  const waiting: WaitingMessages = {
    list: [
      { id: "a", text: "First", for: { kind: "computer" } },
      { id: "b", text: "Second", for: { kind: "computer" } },
    ],
    hold: done,
    release,
    change: done,
    cancel: done,
    restore: done,
    settle: vi.fn(),
    confirm: done,
    ...over,
  };
  const { result } = renderHook(() =>
    useWaitingMessages(waiting, {
      conversation: "main",
      computerName: "Studio",
      draft: "",
      onDraftChange: vi.fn(),
      onWrite: vi.fn(),
      onProblem,
    }),
  );
  return { result, release, onProblem };
}

test("another message that is changed meanwhile lets go of the first one", async () => {
  const answers = new Map<string, (outcome: WaitingOutcome) => void>();
  const { result, release } = field({
    hold: (id) => new Promise((resolve) => answers.set(id, resolve)),
  });
  act(() => result.current.act("a", "edit"));
  act(() => result.current.act("b", "edit"));
  expect(release).toHaveBeenCalledWith("a");
  await act(async () => answers.get("b")?.("done"));
  await act(async () => answers.get("a")?.("done"));
  expect(result.current.draft).toBe("Second");
  expect(release).not.toHaveBeenCalledWith("b");
});

test("a computer that did not answer is not said to have sent the message", async () => {
  const { result, onProblem } = field({ cancel: async () => "unavailable" });
  act(() => result.current.act("a", "cancel"));
  await waitFor(() =>
    expect(onProblem).toHaveBeenCalledWith(
      "Studio did not confirm it. Check the message, then try again.",
    ),
  );
});

test("a message that is on its way says so", async () => {
  const { result, onProblem } = field({ cancel: async () => "conflict" });
  act(() => result.current.act("a", "cancel"));
  await waitFor(() =>
    expect(onProblem).toHaveBeenCalledWith(
      "This message is on its way already, or open in another window.",
    ),
  );
});
