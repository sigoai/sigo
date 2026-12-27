import type { BotDecisionCardView } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { BotDecisionCard } from "./bot-decision-card.tsx";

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
  test("a proposal explains its origin and waits for full text before Start", () => {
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
    render(<BotDecisionCard card={card} onAnswer={onAnswer} onOpenOutside={onOpenOutside} />);
    fireEvent.click(screen.getByRole("button", { name: "Asked by Mei in #eng (Telegram)" }));
    expect(onOpenOutside).toHaveBeenCalledExactlyOnceWith("group_1");
    expect(screen.getByText("Proposed Task")).toBeVisible();
    expect(screen.getByText("It is done when")).toBeVisible();
    expect(screen.getByText("Keep the same totals")).toBeVisible();
    const start = screen.getByRole("button", { name: "Start" });
    expect(start).toBeDisabled();
    expect(screen.getByText("Cut here. 1 more character")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show full text" }));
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

  test("a Guardrail caused by text from outside says so in plain words and leads to Bot settings", () => {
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
    const { rerender } = render(
      <BotDecisionCard card={outside} botName="Iris" onOpenBotSettings={onOpenBotSettings} />,
    );
    const text = screen.getByRole("region", { name: /Guardrail/i }).textContent;
    expect(text).toContain("Iris received text from outside");
    expect(text).toContain("start fresh in Bot settings");
    expect(text).not.toMatch(/taint|untrusted/i);
    fireEvent.click(screen.getByRole("button", { name: "Open Bot settings" }));
    expect(onOpenBotSettings).toHaveBeenCalledOnce();

    // Starting fresh would not end any other rule.
    rerender(
      <BotDecisionCard card={baseGuardrail} botName="Iris" onOpenBotSettings={onOpenBotSettings} />,
    );
    expect(screen.queryByRole("button", { name: "Open Bot settings" })).toBeNull();
  });

  test("Guardrail with a long action cannot be approved before the full text was shown", () => {
    const onAnswer = vi.fn();
    const { rerender } = render(<BotDecisionCard card={longGuardrail} onAnswer={onAnswer} />);
    const cardEl = screen.getByRole("region", { name: /Guardrail/i });
    const approve = () => screen.getByRole<HTMLButtonElement>("button", { name: /Approve/i });

    expect(screen.queryByText(/rm -rf/)).toBeNull();
    expect(screen.getByText("Cut here. 220 more characters")).toBeTruthy();
    expect(approve().disabled).toBe(true);
    fireEvent.keyDown(cardEl, { key: "Enter", metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Show full text" }));
    expect(screen.getByText(longCommand)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Pending action" }));

    // Another version can hold other text.
    rerender(<BotDecisionCard card={{ ...longGuardrail, version: 2 }} onAnswer={onAnswer} />);
    expect(approve().disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Show full text" }));
    fireEvent.click(approve());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      decision: "approve",
      fullTextOpened: true,
    });
  });

  test("Cmd+Enter on the Approve button answers once", () => {
    const onAnswer = vi.fn();
    render(<BotDecisionCard card={baseGuardrail} onAnswer={onAnswer} />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Approve/i }), {
      key: "Enter",
      metaKey: true,
    });
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  test("Guardrail whose text an older computer may have cut can only be declined", () => {
    const card = {
      ...baseGuardrail,
      payload: { ...baseGuardrail.payload, actionCommand: "a".repeat(400) },
    } as BotDecisionCardView;
    render(<BotDecisionCard card={card} onAnswer={vi.fn()} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Approve/i }).disabled).toBe(true);
    expect(screen.getByText(/may be cut/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show full text" })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Decline/i }).disabled).toBe(
      false,
    );
  });

  test("Guardrail approves on click or Cmd+Enter and never approves on bare Enter", () => {
    const onAnswer = vi.fn();
    render(<BotDecisionCard card={baseGuardrail} onAnswer={onAnswer} />);

    const cardEl = screen.getByRole("region", { name: /Guardrail/i });
    const approveBtn = screen.getByRole("button", { name: /Approve/i });

    // Bare Enter on card or Approve button must NEVER approve.
    fireEvent.keyDown(cardEl, { key: "Enter" });
    fireEvent.keyDown(approveBtn, { key: "Enter" });
    expect(onAnswer).not.toHaveBeenCalled();

    // Cmd+Enter (Meta+Enter) approves explicitly.
    fireEvent.keyDown(cardEl, { key: "Enter", metaKey: true });
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith({ decision: "approve", fullTextOpened: true });

    // Explicit click approves as well.
    fireEvent.click(approveBtn);
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  test("Question card selects quick option and supports inline quoted reply", () => {
    const onAnswer = vi.fn();
    const onReply = vi.fn();
    const questionCard: BotDecisionCardView = {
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
          { key: "1", label: "Safari only" },
          { key: "2", label: "Both browsers" },
        ],
      },
      createdAt: 1_000,
      updatedAt: 1_000,
    };

    render(<BotDecisionCard card={questionCard} onAnswer={onAnswer} onReply={onReply} />);
    fireEvent.click(screen.getByRole("button", { name: /Safari only/i }));
    expect(onAnswer).toHaveBeenCalledWith({
      kind: "option",
      optionKey: "1",
      label: "Safari only",
    });

    fireEvent.click(screen.getByRole("button", { name: /^Reply$/i }));
    const input = screen.getByRole("textbox", { name: /Reply to decision/i });
    fireEvent.change(input, { target: { value: "Check Safari 17 first" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send$/i }));
    expect(onReply).toHaveBeenCalledWith("Check Safari 17 first");
  });

  test("Collapsed resolvedElsewhere and Expired states render accurately with disabled actions", () => {
    const resolved: BotDecisionCardView = {
      ...baseGuardrail,
      status: "answered",
      version: 2,
      answer: { decision: "approve" },
      answeredBy: "iPhone",
      settledAt: 2_000,
    };

    const { rerender } = render(
      <BotDecisionCard card={resolved} currentDeviceLabel="MacBook Pro" timeLabel="2 min ago" />,
    );
    expect(screen.getByText(/Approved on iPhone/)).toBeDefined();

    const expired: BotDecisionCardView = {
      ...baseGuardrail,
      status: "expired",
      version: 2,
      staleReason: "Expired · the turn was stopped",
      settledAt: 2_000,
    };
    rerender(<BotDecisionCard card={expired} />);
    expect(screen.getByText(/Expired · the turn was stopped/)).toBeDefined();
    expect(screen.getByRole("button", { name: /Approve/i })).toHaveProperty("disabled", true);
  });

  test("an old card about a task is one line without actions", () => {
    const { rerender } = render(
      <BotDecisionCard
        onAnswer={vi.fn()}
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
    expect(screen.getByText("Safari pay button · This is now a Task of the Bot.")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();

    rerender(
      <BotDecisionCard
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
    expect(screen.getByRole("region", { name: "Failed Coupon rules" })).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("BotDecisionCard turn Error cards (decision 0122)", () => {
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

  test("a model failure shows the cause, the agent's last output, and Retry / Open model settings", () => {
    const onAnswer = vi.fn();
    const onOpenModelSettings = vi.fn();
    render(
      <BotDecisionCard
        card={modelFailure}
        botName="Iris"
        onAnswer={onAnswer}
        onOpenModelSettings={onOpenModelSettings}
      />,
    );

    expect(
      screen.getByRole("region", { name: "Failed Codex stopped before answering" }),
    ).toBeTruthy();
    expect(screen.getByText("Last output from codex")).toBeTruthy();
    expect(screen.getByText(/error: stream disconnected/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open model settings" }));
    expect(onOpenModelSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "retry" });
  });

  test("an interrupted turn quotes the unanswered message and offers Dismiss / Retry", () => {
    const onAnswer = vi.fn();
    render(
      <BotDecisionCard
        botName="Iris"
        onAnswer={onAnswer}
        card={{
          ...modelFailure,
          id: "card_e_int",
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

    expect(screen.getByText("Check the JPY rounding")).toBeTruthy();
    expect(screen.getByText(/Iris does not rerun it on its own/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
  });

  test("a turn that no message started can be run again", () => {
    const onAnswer = vi.fn();
    const { retryItemId: _, ...payload } = modelFailure.payload;
    render(
      <BotDecisionCard
        botName="Iris"
        onAnswer={onAnswer}
        card={{ ...modelFailure, kind: "error", payload: { ...payload, retryTurnId: "turn_1" } }}
      />,
    );
    expect(screen.queryByText(/your last message/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "retry" });
  });

  test("a Routine turn failure has no Retry: Open model settings and Dismiss only", () => {
    const onAnswer = vi.fn();
    render(
      <BotDecisionCard
        botName="Iris"
        onAnswer={onAnswer}
        onOpenModelSettings={() => undefined}
        card={{
          ...modelFailure,
          id: "card_e_routine",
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
    expect(screen.getByRole("button", { name: "Open model settings" })).toBeTruthy();
    expect(screen.queryByText(/Retry sends your last message again/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
  });

  test("an interrupted Routine turn offers Dismiss without Retry", () => {
    render(
      <BotDecisionCard
        botName="Iris"
        onAnswer={() => undefined}
        card={{
          ...modelFailure,
          id: "card_e_routine_int",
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
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByText(/Retry sends it again/)).toBeNull();
  });

  test("a retried card collapses to 'You retried the message'", () => {
    render(
      <BotDecisionCard
        card={{
          ...modelFailure,
          status: "answered",
          answer: { decision: "retry" },
          answeredBy: "You",
        }}
      />,
    );
    expect(screen.getByText("You retried the message")).toBeTruthy();
  });
});
