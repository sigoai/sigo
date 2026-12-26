import type { FailedQuestionView, FailureCauseView } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { FailedQuestionCard } from "./failed-question-card.tsx";
import { LeftoverChangesCard } from "./leftover-changes-card.tsx";
import { ReviewChanges } from "./review-changes.tsx";

const LOST: FailureCauseView = { kind: "lost", taskTitle: "Remove the old payment code", tries: 2 };
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

function show(cause: FailureCauseView, state?: FailedQuestionView["state"]) {
  const onAnswer = vi.fn();
  render(
    <FailedQuestionCard
      question={{
        cause,
        waiting: "4m",
        state: state ?? { state: "open", delivery: { state: "idle" } },
      }}
      botName="Iris"
      place={{ kind: "chat" }}
      onAnswer={onAnswer}
    />,
  );
  return onAnswer;
}

describe("FailedQuestionCard", () => {
  test("says Failed, what was said word for word, and answers with a next step", () => {
    const said = "fatal: **No space** left on device";
    const onAnswer = show({ kind: "worktree", taskTitle: "Fix Safari pay click", tries: 2, said });
    expect(
      screen.getByRole("region", {
        name: "Question, failed: The Worktree could not be made. How should Iris go on?",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByLabelText("What Git said").textContent).toBe(said);
    fireEvent.click(button("Try again"));
    expect(onAnswer).toHaveBeenCalledWith({ kind: "restart" });
  });

  test("Cancel Task asks once, and Keep it changes nothing", () => {
    const onAnswer = show(LOST);
    fireEvent.click(button("Cancel Task\u2026"));
    expect(screen.getByText("Cancel this Task?")).toBeTruthy();
    fireEvent.click(button("Keep it"));
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(button("Cancel Task\u2026"));
    fireEvent.click(button("Cancel Task"));
    expect(onAnswer).toHaveBeenCalledWith({ kind: "cancel_task" });
  });

  test("tells the Bot what to do in the card", () => {
    const onAnswer = show(LOST);
    fireEvent.click(button("Tell Iris what to do\u2026"));
    const field = screen.getByRole("textbox", { name: "What should Iris do?" });
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "Start with the tests" } });
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(onAnswer).toHaveBeenCalledWith({ kind: "tell", text: "Start with the tests" });
  });

  test("no step works while the computer is offline", () => {
    const onAnswer = show(LOST, {
      state: "offline",
      computer: { kind: "own", name: "MacBook Pro" },
      readAgo: "4 minutes",
    });
    expect(screen.getByRole("status").textContent).toContain("MacBook Pro keeps this Task.");
    for (const name of ["Start again", "Tell Iris what to do\u2026", "Cancel Task\u2026"]) {
      expect(button(name).disabled).toBe(true);
      fireEvent.click(button(name));
    }
    expect(onAnswer).not.toHaveBeenCalled();
  });
});

describe("LeftoverChangesCard", () => {
  test("discards only after it was asked once", () => {
    const onAnswer = vi.fn();
    render(
      <LeftoverChangesCard
        place={{ kind: "chat" }}
        leftover={{
          revision: 1,
          directory: "/tmp/w",
          fileCount: 1,
          missing: [],
          canDiscard: true,
          files: [{ path: "src/pay.tsx", lines: { added: 11, removed: 3 } }],
          state: { state: "open", delivery: { state: "idle" } },
        }}
        onAnswer={onAnswer}
      />,
    );
    fireEvent.click(button("Discard changes\u2026"));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByText("Discard the changes in 1 file?")).toBeTruthy();
    fireEvent.click(button("Discard changes"));
    expect(onAnswer).toHaveBeenCalledWith({ kind: "discard" });
  });
});

describe("ReviewChanges", () => {
  test("a failed read says why and can be tried again", () => {
    const onRetry = vi.fn();
    render(
      <ReviewChanges
        revision={1}
        diff={{ state: "failed", reason: "The Cloud computer did not reply." }}
        onClose={vi.fn()}
        onRetry={onRetry}
        onShowFile={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "The changes could not be read. The Cloud computer did not reply.",
    );
    fireEvent.click(button("Try again"));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  test("a long file waits for a press, and a picture says so", () => {
    const onShowFile = vi.fn();
    render(
      <ReviewChanges
        revision={1}
        diff={{
          state: "ready",
          added: 6,
          removed: 26,
          fileCount: 2,
          files: [
            { path: "pnpm-lock.yaml", kind: "long", added: 6, removed: 26, reading: false },
            { path: "src/pay-icon.png", kind: "picture" },
          ],
        }}
        onClose={vi.fn()}
        onRetry={vi.fn()}
        onShowFile={onShowFile}
      />,
    );
    fireEvent.click(button("Show it"));
    expect(onShowFile).toHaveBeenCalledWith("pnpm-lock.yaml");
    expect(screen.getByText("A picture. Its lines cannot be shown.")).toBeTruthy();
  });
});
