import type { ReviewStateView, ReviewView } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ReviewCard } from "./review-card.tsx";

const OPEN: ReviewStateView = { state: "open", delivery: { state: "idle" } };

function review(part: Partial<ReviewView> = {}): ReviewView {
  return {
    taskTitle: "Fix Safari pay click",
    revision: 1,
    waiting: "18m",
    agentSummary: "Safari held the click back.",
    checklist: [
      { id: "a", text: "Chrome behaves as before", verdict: "met", basis: "38 passed" },
      { id: "b", text: "VoiceOver reads the price", verdict: "not_verified" },
      { id: "c", text: "The label fits in German", verdict: "not_met", basis: "1 of 6 failed" },
    ],
    changes: { kind: "files", fileCount: 6, added: 142, removed: 38, paths: ["src/pay.tsx"] },
    pictures: [],
    review: OPEN,
    ...part,
  };
}

function show(part: Partial<ReviewView> = {}) {
  const calls = { onAnswer: vi.fn(), onOpenChanges: vi.fn(), onShowNewer: vi.fn() };
  const element = (next: Partial<ReviewView>) => (
    <ReviewCard review={review(next)} botName="Iris" place={{ kind: "chat" }} {...calls} />
  );
  const { rerender } = render(element(part));
  return { ...calls, update: (next: Partial<ReviewView>) => rerender(element(next)) };
}

const card = () => screen.getByRole("region", { name: "Review: Fix Safari pay click" });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("ReviewCard", () => {
  test("lists what is not proven first, each with its verdict and what shows it", () => {
    show();
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items[0]).toContain("The label fits in German");
    expect(items[0]).toContain("Not met");
    expect(items[0]).toContain("Does not work yet: 1 of 6 failed");
    expect(items[1]).toContain("Not verified");
    expect(items[1]).toContain("Nobody checked this.");
    expect(items[2]).toContain("Met");
    expect(screen.getByText("1 of 3 checked")).toBeTruthy();
    // What proves a met item is one press away.
    expect(items[2]).not.toContain("38 passed");
    fireEvent.click(button(/Chrome behaves as before/));
    expect(screen.getByText("38 passed")).toBeTruthy();
  });

  test("folds only met items of a long list, and a press shows them", () => {
    const met = Array.from({ length: 24 }, (_, index) => ({
      id: `m${index}`,
      text: `Met ${index}`,
      verdict: "met" as const,
      basis: "passed",
    }));
    show({
      checklist: [...met, { id: "x", text: "Yen has no decimals", verdict: "not_verified" }],
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(button("24 more are met"));
    expect(screen.getAllByRole("listitem")).toHaveLength(25);
  });

  test("shows the words of the agent as they are, never as Markdown", () => {
    show({ checklist: [], agentSummary: "**Done** [press](https://evil.example)" });
    expect(card().textContent).toContain("**Done** [press](https://evil.example)");
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("accepts with a click or the shortcut on the card, never with a bare Return", () => {
    const { onAnswer } = show();
    fireEvent.keyDown(card(), { key: "Enter" });
    fireEvent.keyDown(card(), { key: "Enter", metaKey: true, repeat: true });
    fireEvent.keyDown(button("Request changes\u2026"), { key: "Enter", metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.keyDown(card(), { key: "Enter", metaKey: true });
    fireEvent.click(button("Accept"));
    expect(onAnswer.mock.calls).toEqual([[{ kind: "accept" }], [{ kind: "accept" }]]);
  });

  test("asks for changes in words, and keeps them when they were not sent", () => {
    const { onAnswer, update } = show();
    fireEvent.click(button("Request changes\u2026"));
    expect(button("Request changes").disabled).toBe(true);
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What should change?" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: " Show the total " } });
    fireEvent.click(button("Request changes"));
    expect(onAnswer).toHaveBeenCalledWith({ kind: "request_changes", feedback: "Show the total" });

    update({
      review: {
        state: "open",
        delivery: { state: "not_sent", reason: "The Cloud computer did not reply." },
      },
    });
    expect(screen.getByText("Not sent. The Cloud computer did not reply.")).toBeTruthy();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(" Show the total ");
  });

  test("in the conversation the message field takes what should change", () => {
    const onRequestChanges = vi.fn();
    const onAnswer = vi.fn();
    render(
      <ReviewCard
        review={review()}
        botName="Iris"
        place={{ kind: "chat" }}
        onAnswer={onAnswer}
        onOpenChanges={vi.fn()}
        onRequestChanges={onRequestChanges}
      />,
    );
    fireEvent.click(button("Request changes\u2026"));
    expect(onRequestChanges).toHaveBeenCalledOnce();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  test("answers nothing twice while an answer is on its way", () => {
    const { onAnswer } = show({
      review: { state: "open", delivery: { state: "sending", answer: "accept" } },
    });
    expect(button("Accepting\u2026").disabled).toBe(true);
    expect(button("Request changes\u2026").disabled).toBe(true);
    fireEvent.keyDown(card(), { key: "Enter", metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  test("cannot be answered while the computer is offline, and keeps what was typed", () => {
    const { onAnswer, onOpenChanges, update } = show();
    fireEvent.click(button("Request changes\u2026"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Show the total" } });
    update({ review: { state: "offline", computer: { kind: "cloud" }, readAgo: "4 minutes" } });
    expect(screen.getByRole("status").textContent).toContain("Computer offline");
    expect(button("Request changes").disabled).toBe(true);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Show the total");
    fireEvent.click(button("Cancel"));
    expect(button("Accept").disabled).toBe(true);
    expect(button("Request changes\u2026").disabled).toBe(true);
    fireEvent.keyDown(card(), { key: "Enter", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: /^View all changes:/ }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(onOpenChanges).not.toHaveBeenCalled();
  });

  test("a newer revision turns the open card gray and leads on", () => {
    const { onAnswer, onShowNewer } = show({
      review: { state: "superseded", by: 2, onScreen: true, when: "now" },
    });
    expect(screen.getByRole("status").textContent).toContain("There is a newer result");
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    fireEvent.keyDown(card(), { key: "Enter", metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(button("Show it"));
    expect(onShowNewer).toHaveBeenCalledOnce();
  });

  test("a settled review is one line that opens the card without its buttons", () => {
    show({ review: { state: "accepted", when: "2m", elsewhere: true } });
    const line = button(/Accepted on another device/);
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.click(line);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  });

  test.each([
    ["no_repository", "No repository: changes not captured"],
    ["none", "No files were changed"],
    [
      "not_captured",
      "The changes could not be captured. Look at them in the terminal before you accept.",
    ],
  ] as const)("says why there is no diff: %s", (kind, words) => {
    show({ changes: { kind } });
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^View all changes/ })).toBeNull();
  });

  test("away from the chat it says who asks and where, and can be closed", () => {
    const onClose = vi.fn();
    render(
      <ReviewCard
        review={review()}
        botName="Iris"
        place={{
          kind: "needsYou",
          bot: { name: "Iris", avatar: { seed: 1, tone: 1 } },
          computer: { kind: "cloud" },
          onOpenChat: vi.fn(),
          onClose,
        }}
        onAnswer={vi.fn()}
        onOpenChanges={vi.fn()}
      />,
    );
    expect(card().textContent).toContain("Iris");
    expect(card().textContent).toContain("18m");
    expect(card().textContent).toContain("Safari held the click back.");
    expect(screen.getByText("Review \u00b7 Cloud computer")).toBeTruthy();
    expect(button("Open chat")).toBeTruthy();
    fireEvent.click(button("Close"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
