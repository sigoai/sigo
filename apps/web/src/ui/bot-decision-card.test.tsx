import type { BotAttachment, BotDecisionCardView } from "@sigo/bots/contract";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { BotDecisionCard, type BotDecisionCardProps } from "./bot-decision-card.tsx";
import { giveTextRoom, scrollTextTo } from "./testing/text-room.ts";

function Card(props: Partial<BotDecisionCardProps> & Pick<BotDecisionCardProps, "card">) {
  return (
    <BotDecisionCard
      currentDeviceLabel="MacBook Pro"
      when="2m"
      botName="Iris"
      onAnswer={() => undefined}
      {...props}
    />
  );
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

const baseGuardrail: BotDecisionCardView = {
  id: "card_g_1",
  botId: "bot_1",
  conversationId: "bot_1",
  kind: "guardrail",
  status: "pending",
  version: 1,
  payload: {
    title: "Add index to orders table",
    ruleId: "merge_main",
    ruleLabel: "No unapproved merge to main branch",
    actionCommand: "git merge origin/main && git push origin main",
  },
  createdAt: 1_000,
  updatedAt: 1_000,
};

const longCommand = `echo ${"a".repeat(800)}; rm -rf ~/work`;
const longGuardrail: BotDecisionCardView = {
  ...baseGuardrail,
  payload: {
    ...baseGuardrail.payload,
    actionCommand: "Cut here.",
    fullTextRequired: true,
    fields: [
      { label: "Command", value: longCommand },
      { label: "Task title", value: "Tidy up" },
    ],
  },
};

describe("BotDecisionCard", () => {
  beforeEach(() => giveTextRoom({ shown: 200, whole: 200 }));

  test("a proposal explains its origin and waits for its end before Start", () => {
    giveTextRoom({ shown: 200, whole: 400 });
    const onAnswer = vi.fn();
    const onOpenOutside = vi.fn();
    const card: BotDecisionCardView = {
      id: "card_1",
      botId: "iris",
      conversationId: "iris",
      status: "pending",
      version: 1,
      createdAt: 1000,
      updatedAt: 1000,
      kind: "question",
      origin: {
        conversationId: "group_1",
        title: "Payout export",
        speaker: "Mei",
        sourceLabel: "#eng (Telegram)",
      },
      payload: {
        title: "Speed up the payout export",
        prompt: "Proposed Task",
        answerableOn: "trusted_device",
        allowFreeText: false,
        options: [
          { key: "start", label: "Start" },
          { key: "decline", label: "Don't start" },
        ],
        proposal: {
          description: "Export in parts",
          checklist: ["Keep the same totals", "x".repeat(601)],
        },
      },
    };
    render(<Card card={card} onAnswer={onAnswer} onOpenOutside={onOpenOutside} />);
    fireEvent.click(screen.getByRole("button", { name: "Asked by Mei in #eng (Telegram)" }));
    expect(onOpenOutside).toHaveBeenCalledExactlyOnceWith("group_1");
    expect(screen.getByRole("region", { name: /^Proposed Task: Speed up/ })).toBeVisible();
    expect(screen.getByText("It is done when")).toBeVisible();
    expect(screen.getByText("Keep the same totals")).toBeVisible();
    const start = screen.getByRole("button", { name: "Start" });
    expect(start).toBeDisabled();
    expect(screen.getByText("x".repeat(601))).toBeVisible();
    scrollTextTo(200);
    expect(start).toBeEnabled();
    fireEvent.keyDown(start, { key: "Enter" });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(start);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      kind: "option",
      optionKey: "start",
      label: "Start",
      fullTextOpened: true,
    });
  });

  test("a proposal names what its agent gets, whole, and why one is not there", () => {
    const long = `receipts-${"x".repeat(120)}.csv`;
    const file = (id: string, name: string, bytes: BotAttachment["bytes"]): BotAttachment => ({
      id,
      name,
      mediaType: "text/csv",
      size: 1_258_291,
      kind: { type: "file" },
      bytes,
      quoted: false,
    });
    const card: BotDecisionCardView = {
      id: "card_1",
      botId: "iris",
      conversationId: "group_1",
      status: "pending",
      version: 1,
      createdAt: 1000,
      updatedAt: 1000,
      kind: "question",
      payload: {
        title: "Speed up the payout export",
        prompt: "Proposed Task",
        answerableOn: "trusted_device",
        allowFreeText: false,
        options: [
          { key: "start", label: "Start" },
          { key: "decline", label: "Don't start" },
        ],
        proposal: { description: "Export in parts", checklist: ["Keep the same totals"] },
      },
      attachments: [
        file("a", long, { state: "kept" }),
        file("b", "merchants.csv", { state: "removed", reason: "by_owner" }),
      ],
    };
    const { rerender } = render(<Card card={card} />);
    const files = () =>
      within(screen.getByRole("list", { name: "Files for the agent" }))
        .getAllByRole("listitem")
        .map((row) => row.textContent);
    expect(files()).toEqual([`${long} 1.2 MB`, "merchants.csv Removed by you"]);
    expect(button("Start")).toBeEnabled();
    // Once settled it is one line, and the names are there when it is opened.
    const answer = { kind: "option", optionKey: "decline", label: "Don't start" } as const;
    rerender(
      <Card
        card={{
          ...card,
          status: "answered",
          answer: { ...answer, source: { kind: "trusted_device" } },
        }}
      />,
    );
    expect(screen.queryByText("merchants.csv")).toBeNull();
    fireEvent.click(button(/Don't start/));
    expect(files()).toHaveLength(2);
    rerender(<Card card={{ ...card, attachments: undefined }} />);
    expect(screen.queryByText("Files for the agent")).toBeNull();
  });

  test("a Guardrail caused by text from outside says so in plain words and leads to Settings", () => {
    const onOpenBotSettings = vi.fn();
    const outside: BotDecisionCardView = {
      ...baseGuardrail,
      payload: {
        ...baseGuardrail.payload,
        ruleId: "tainted_write",
        ruleLabel: "Untrusted content taint guard",
        detail: "The Bot's context includes untrusted external content",
      },
    };
    const { rerender } = render(<Card card={outside} onOpenBotSettings={onOpenBotSettings} />);
    const text = screen.getByRole("region", { name: /Needs your approval/ }).textContent;
    expect(text).toContain("Iris received text from outside");
    expect(text).not.toMatch(/taint|untrusted/i);
    fireEvent.click(button("Open Settings"));
    expect(onOpenBotSettings).toHaveBeenCalledOnce();

    // Starting fresh would not end any other rule.
    rerender(<Card card={baseGuardrail} onOpenBotSettings={onOpenBotSettings} />);
    expect(screen.getByText(/No unapproved merge to main branch/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull();
  });

  test("a Guardrail with a long action cannot be approved before its end was on the screen", () => {
    giveTextRoom({ shown: 200, whole: 960 });
    const onAnswer = vi.fn();
    const { rerender } = render(<Card card={longGuardrail} onAnswer={onAnswer} />);
    const card = screen.getByRole("region", { name: /Needs your approval/ });

    expect(screen.getByText(longCommand)).toBeTruthy();
    expect(button(/Approve/)).toBeDisabled();
    expect(button(/Approve/)).toHaveAccessibleDescription("38 more lines");
    expect(button("Decline")).toBeEnabled();
    fireEvent.keyDown(card, { key: "Enter", metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();

    scrollTextTo(740);
    expect(button("1 more line")).toBeVisible();
    expect(button(/Approve/)).toBeDisabled();
    scrollTextTo(760);
    expect(button(/Approve/)).toBeEnabled();
    // It was read, also after a look back.
    scrollTextTo(0);
    expect(button(/Approve/)).toBeEnabled();

    // Another version can hold other text.
    rerender(<Card card={{ ...longGuardrail, version: 2 }} onAnswer={onAnswer} />);
    expect(button(/Approve/)).toBeDisabled();
    fireEvent.click(button("38 more lines"));
    scrollTextTo(760);
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: "Enter", metaKey: true });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ decision: "approve", fullTextOpened: true });
  });

  test("a text that was not drawn counts as not read", () => {
    giveTextRoom({ shown: 0, whole: 0 });
    render(<Card card={baseGuardrail} />);
    expect(button(/Approve/)).toBeDisabled();
  });

  test("Cmd+Enter on the Approve button answers once", () => {
    const onAnswer = vi.fn();
    render(<Card card={baseGuardrail} onAnswer={onAnswer} />);
    fireEvent.keyDown(button(/Approve/), { key: "Enter", metaKey: true });
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  test("a Guardrail whose text an older computer may have cut can only be declined", () => {
    const onAnswer = vi.fn();
    const card = {
      ...baseGuardrail,
      payload: { ...baseGuardrail.payload, actionCommand: "a".repeat(400) },
    } as BotDecisionCardView;
    render(<Card card={card} onAnswer={onAnswer} />);
    expect(button(/Approve/).disabled).toBe(true);
    expect(screen.getByText(/may be cut/)).toBeTruthy();
    fireEvent.click(button("Decline"));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ decision: "reject" });
  });

  test("a Guardrail approves on click or Cmd+Enter and never on bare Enter", () => {
    const onAnswer = vi.fn();
    render(<Card card={baseGuardrail} onAnswer={onAnswer} />);
    const card = screen.getByRole("region", { name: /Needs your approval/ });

    fireEvent.keyDown(card, { key: "Enter" });
    fireEvent.keyDown(button(/Approve/), { key: "Enter" });
    expect(onAnswer).not.toHaveBeenCalled();

    fireEvent.keyDown(card, { key: "Enter", metaKey: true });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ decision: "approve", fullTextOpened: true });

    fireEvent.click(button(/Approve/));
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  test("a question takes an option by click or by its number, and no number while a message is written", () => {
    const onAnswer = vi.fn();
    const card: BotDecisionCardView = {
      id: "card_q_1",
      botId: "bot_1",
      conversationId: "bot_1",
      kind: "question",
      status: "pending",
      version: 1,
      payload: {
        answerableOn: "typing",
        title: "Safari pay button",
        prompt: "Fix Safari only or both?",
        options: [
          { key: "safari", label: "Safari only" },
          { key: "both", label: "Both browsers" },
        ],
      },
      createdAt: 1_000,
      updatedAt: 1_000,
    };
    const { rerender } = render(<Card card={card} onAnswer={onAnswer} />);
    fireEvent.click(button(/Safari only/));
    expect(onAnswer).toHaveBeenLastCalledWith({
      kind: "option",
      optionKey: "safari",
      label: "Safari only",
    });
    const region = screen.getByRole("region", { name: "Safari pay button" });
    fireEvent.keyDown(region, { key: "2" });
    expect(onAnswer).toHaveBeenLastCalledWith({
      kind: "option",
      optionKey: "both",
      label: "Both browsers",
    });

    rerender(<Card card={card} keys={false} onAnswer={onAnswer} />);
    fireEvent.keyDown(region, { key: "1" });
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  test("nothing can be answered while an answer is on its way or the computer is away", () => {
    const onAnswer = vi.fn();
    const { rerender } = render(<Card card={baseGuardrail} pending onAnswer={onAnswer} />);
    expect(button(/Approve/).disabled).toBe(true);
    expect(button("Decline").disabled).toBe(true);

    rerender(<Card card={baseGuardrail} offlineComputer="Studio" onAnswer={onAnswer} />);
    expect(screen.getByText("Studio is offline")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("region"), { key: "Enter", metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();

    rerender(<Card card={baseGuardrail} problem="Not sent. Try again." onAnswer={onAnswer} />);
    expect(screen.getByText("Not sent. Try again.")).toBeTruthy();
    expect(button(/Approve/).disabled).toBe(false);
  });

  test("a settled card is one line that says who answered, and opens without its buttons", () => {
    const { rerender } = render(
      <Card
        card={{
          ...baseGuardrail,
          status: "answered",
          version: 2,
          answer: { decision: "approve" },
          answeredBy: "iPhone",
          settledAt: 2_000,
        }}
      />,
    );
    const line = screen.getByRole("button", { name: /Approved/ });
    expect(line.textContent).toContain("Answered on iPhone \u00b7 2m");
    fireEvent.click(line);
    expect(screen.getByText("git merge origin/main && git push origin main")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

    rerender(
      <Card
        card={{
          ...baseGuardrail,
          status: "expired",
          version: 2,
          staleReason: "The turn was stopped",
          settledAt: 2_000,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: /No longer needed/ }).textContent).toContain(
      "The turn was stopped",
    );
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  test("an old card about a task is history, whether or not somebody answered it", () => {
    const { rerender } = render(
      <Card
        card={{
          id: "card_d_1",
          botId: "bot_1",
          conversationId: "bot_1",
          kind: "delivery",
          status: "superseded",
          version: 2,
          staleReason: "This is now a Task of the Bot.",
          payload: { title: "Safari pay button" },
          createdAt: 1_000,
          updatedAt: 1_000,
        }}
      />,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(button(/Safari pay button/).textContent).toContain("This is now a Task of the Bot.");

    rerender(
      <Card
        card={{
          id: "card_e_1",
          botId: "bot_1",
          conversationId: "bot_1",
          kind: "error",
          status: "answered",
          version: 2,
          payload: { title: "Coupon rules", summary: "Two tries failed." },
          answer: { decision: "cancel_task" },
          answeredBy: "You",
          createdAt: 1_000,
          updatedAt: 1_000,
        }}
      />,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(button(/Coupon rules/).textContent).toContain("Task canceled");
  });
});

describe("BotDecisionCard of a turn without an answer (decision 0122)", () => {
  const modelFailure: BotDecisionCardView = {
    id: "card_e_model",
    botId: "bot_1",
    conversationId: "bot_1",
    kind: "error",
    status: "pending",
    version: 1,
    payload: {
      title: "Codex stopped before answering",
      summary: "Codex exited with code 1 before its first reply.",
      meta: "Turn ended",
      cause: "model",
      turnId: "turn_1",
      retryItemId: "item_1",
      failureCode: "process_exit",
      agentLabel: "codex",
      outputTail: ["error: stream disconnected", "error: Codex exited (code 1)"],
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };

  test("a model failure shows the last output of the agent, Retry and another model", () => {
    const onAnswer = vi.fn();
    const onUseAnotherModel = vi.fn();
    render(<Card card={modelFailure} onAnswer={onAnswer} onUseAnotherModel={onUseAnotherModel} />);

    expect(screen.getByRole("region", { name: "Iris did not get an answer" })).toBeTruthy();
    expect(screen.getByLabelText("What codex said").textContent).toBe(
      "error: stream disconnected\nerror: Codex exited (code 1)",
    );
    fireEvent.click(button("Use another model"));
    expect(onUseAnotherModel).toHaveBeenCalledOnce();
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(button("Retry"));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ decision: "retry" });
  });

  test("a full conversation offers a fresh start and another try", () => {
    const onAnswer = vi.fn();
    const onStartFresh = vi.fn();
    const full: BotDecisionCardView = {
      ...modelFailure,
      kind: "error",
      payload: {
        title: "This conversation is full",
        summary: "Iris could not sum up the older messages.",
        cause: "context_full",
        retryItemId: "item_1",
      },
    };
    render(<Card card={full} onAnswer={onAnswer} onStartFresh={onStartFresh} />);
    fireEvent.click(button("Start fresh\u2026"));
    expect(onStartFresh).toHaveBeenCalledOnce();
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(button("Try again"));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ decision: "retry" });
  });

  test("an interrupted turn quotes the unanswered message and offers Dismiss and Retry", () => {
    const onAnswer = vi.fn();
    render(
      <Card
        onAnswer={onAnswer}
        card={{
          ...modelFailure,
          payload: {
            title: "Your message was interrupted",
            summary: "Sigo restarted on MacBook Pro while Iris was answering.",
            meta: "Not answered",
            cause: "interrupted",
            turnId: "turn_2",
            retryItemId: "item_2",
            quote: "Check the JPY rounding",
          },
        }}
      />,
    );
    expect(screen.getByRole("group", { name: "Your message" }).textContent).toBe(
      "Check the JPY rounding",
    );
    expect(button("Retry").disabled).toBe(false);
    fireEvent.click(button("Dismiss"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
  });

  test("a turn that no message started can be run again", () => {
    const onAnswer = vi.fn();
    const { retryItemId: _, ...payload } = modelFailure.payload;
    render(
      <Card
        onAnswer={onAnswer}
        card={{ ...modelFailure, kind: "error", payload: { ...payload, retryTurnId: "turn_1" } }}
      />,
    );
    expect(screen.queryByText(/your message/)).toBeNull();
    fireEvent.click(button("Retry"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "retry" });
  });

  test("a Routine turn failure has no Retry, only another model and Dismiss", () => {
    const onAnswer = vi.fn();
    render(
      <Card
        onAnswer={onAnswer}
        card={{
          ...modelFailure,
          payload: {
            title: "Codex stopped before answering",
            summary: "Codex exited with code 3.",
            cause: "model",
            turnId: "turn_r",
            failureCode: "process_exit",
          },
        }}
      />,
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText(/Retry sends/)).toBeNull();
    expect(button("Use another model").disabled).toBe(false);
    fireEvent.click(button("Dismiss"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
  });

  test("an interrupted Routine turn offers Dismiss without Retry", () => {
    render(
      <Card
        card={{
          ...modelFailure,
          payload: {
            title: "A Routine was interrupted",
            summary: "Sigo restarted on MacBook Pro while Iris was working on a Routine.",
            meta: "Not finished",
            cause: "interrupted",
            turnId: "turn_3",
          },
        }}
      />,
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(button("Dismiss").disabled).toBe(false);
  });

  test("a retried card becomes the line that it was sent again", () => {
    render(
      <Card
        card={{
          ...modelFailure,
          status: "answered",
          answer: { decision: "retry" },
          answeredBy: "You",
        }}
      />,
    );
    expect(button(/Sent again/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
