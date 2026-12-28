import type { FailedQuestionView, FailureCauseView } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { DecisionCardPlace } from "./decision-card-parts.tsx";
import { FailedQuestionCard } from "./failed-question-card.tsx";
import { LeftoverChangesCard } from "./leftover-changes-card.tsx";
import { ReviewChanges } from "./review-changes.tsx";

const LOST: FailureCauseView = { kind: "lost", taskTitle: "Remove the old payment code", tries: 2 };
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

function show(
  cause: FailureCauseView,
  state?: FailedQuestionView["state"],
  place: DecisionCardPlace = { kind: "chat" },
) {
  const onAnswer = vi.fn();
  render(
    <FailedQuestionCard
      question={{
        cause,
        waiting: "4m",
        state: state ?? { state: "open", delivery: { state: "idle" } },
      }}
      botName="Iris"
      place={place}
      onAnswer={onAnswer}
    />,
  );
  return onAnswer;
}

describe("FailedQuestionCard", () => {
  test("says what was said word for word, and answers with a next step", () => {
    const said = "fatal: **No space** left on device";
    const onAnswer = show({ kind: "worktree", taskTitle: "Fix Safari pay click", tries: 2, said });
    expect(
      screen.getByRole("region", {
        name: "Question, failed: The work could not start",
      }),
    ).toBeTruthy();
    expect(screen.getByLabelText("What Git said").textContent).toBe(said);
    fireEvent.click(button("Try again"));
    expect(onAnswer).toHaveBeenCalledWith({ kind: "restart" });
  });

  test("away from the chat it says Failed, who asks and how long it waits", () => {
    const onClose = vi.fn();
    show(LOST, undefined, {
      kind: "needsYou",
      bot: { name: "Iris", avatar: { seed: 1, tone: 1 } },
      computer: { kind: "cloud" },
      onOpenChat: vi.fn(),
      onClose,
    });
    const card = screen.getByRole("region").textContent;
    for (const word of [
      "Iris",
      "Failed",
      "Remove the old payment code \u00b7 Cloud computer",
      "4m",
    ])
      expect(card).toContain(word);
    fireEvent.click(button("Close"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  test("at the bottom of the conversation the message field takes the words", () => {
    const onAnswer = show(LOST, undefined, { kind: "bottom" });
    expect(screen.queryByRole("button", { name: /Tell Iris/ })).toBeNull();
    fireEvent.click(button("Start again"));
    expect(onAnswer).toHaveBeenCalledWith({ kind: "restart" });
    fireEvent.click(button("Cancel Task\u2026"));
    fireEvent.click(button("Cancel Task"));
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "cancel_task" });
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
  test("a failed read says why and closes", () => {
    const onClose = vi.fn();
    render(
      <ReviewChanges
        diff={{ state: "failed", reason: "The Cloud computer did not reply." }}
        onClose={onClose}
        onShowFile={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "The changes could not be read. The Cloud computer did not reply.",
    );
    fireEvent.click(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  test("a long file waits for a press, and a picture says so", () => {
    const onShowFile = vi.fn();
    render(
      <ReviewChanges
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
        onShowFile={onShowFile}
      />,
    );
    fireEvent.click(button("Show it"));
    expect(onShowFile).toHaveBeenCalledWith("pnpm-lock.yaml");
    expect(screen.getByText("A picture. Its lines cannot be shown.")).toBeTruthy();
  });
});
