import type { BotDecisionCardView } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { BotDecisionCard } from "./bot-decision-card.tsx";

const baseGuardrail: BotDecisionCardView = {
  id: "card_g_1",
  botId: "bot_1",
  taskId: "task_43",
  taskNumber: 43,
  kind: "guardrail",
  status: "pending",
  version: 1,
  payload: {
    taskId: "task_43",
    taskNumber: 43,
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
    render(
      <BotDecisionCard card={baseGuardrail} onAnswer={onAnswer} onOpenTerminal={() => undefined} />,
    );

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
      taskId: "task_41",
      taskNumber: 41,
      kind: "question",
      status: "pending",
      version: 1,
      payload: {
        taskId: "task_41",
        taskNumber: 41,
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

  test("Question card asks several questions in turn and sends every pick at once (decision 0141)", () => {
    const onAnswer = vi.fn();
    const card: BotDecisionCardView = {
      id: "card_q_2",
      botId: "bot_1",
      kind: "question",
      status: "pending",
      version: 1,
      createdAt: 1_000,
      updatedAt: 1_000,
      payload: {
        title: "Place the materials",
        prompt: "Where?",
        options: [],
        questions: [
          {
            header: "Place",
            question: "Where?",
            options: [
              { key: "1", label: "Materials", description: "Next to rules", keys: ["1"] },
              { key: "2", label: "Other reply…", keys: ["2"], typed: true },
            ],
          },
          {
            question: "Which parts?",
            multiple: true,
            options: [
              { key: "1", label: "Rules", keys: ["1"] },
              { key: "2", label: "Memory", keys: ["2"] },
            ],
          },
        ],
      },
    };
    render(<BotDecisionCard card={card} onAnswer={onAnswer} />);
    expect(screen.getByText("Place · 1 of 2")).toBeTruthy();
    expect(screen.getByText("Next to rules")).toBeTruthy();
    // `Other` takes a typed reply: it opens the card's reply instead of answering.
    fireEvent.click(screen.getByRole("button", { name: /Other reply/ }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /Materials/ }));
    expect(screen.getByText("2 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Memory/ }));
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ kind: "picks", picks: [["1"], ["2"]] });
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
      staleReason: "Expired · task #43 was canceled",
      settledAt: 2_000,
    };
    rerender(<BotDecisionCard card={expired} onOpenTerminal={() => undefined} />);
    expect(screen.getByText(/Expired · task #43 was canceled/)).toBeDefined();
    expect(screen.getByRole("button", { name: /Approve/i })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /Open terminal/i })).toHaveProperty("disabled", true);
  });

  test("Delivery card renders QA media, 3 Live Preview states, clickable change list, Request changes, and enforces Cmd+Enter / click on Approve merge (never bare Enter)", () => {
    const onAnswer = vi.fn();
    const onOpenPreview = vi.fn();
    const onWakePreview = vi.fn();
    const onOpenFileDiff = vi.fn();
    const onOpenMedia = vi.fn();

    const baseDelivery: BotDecisionCardView = {
      id: "card_d_1",
      botId: "bot_1",
      taskId: "task_41",
      taskNumber: 41,
      kind: "delivery",
      status: "pending",
      version: 1,
      payload: {
        proofId: "proof_41",
        taskId: "task_41",
        taskNumber: 41,
        title: "Safari pay button unresponsive to clicks",
        elapsedLabel: "18m elapsed",
        additions: 142,
        deletions: 38,
        summary: [
          "Trigger on pointerup instead of click",
          "Make the pay button keyboard-reachable",
        ],
        criteria: [
          { id: "c1", text: "Safari 17 opens modal", status: "verified", note: "e2e" },
          {
            id: "c2",
            text: "VoiceOver reads button state",
            status: "pending",
            note: "needs check",
          },
        ],
        checks: ["Unit tests 412 passed", "CI passed"],
        media: [
          { id: "m1", kind: "screenshot", label: "Safari · pay page", mimeType: "image/png" },
          {
            id: "m2",
            kind: "recording",
            label: "Recording 0:42",
            mimeType: "video/webm",
            durationLabel: "0:42",
          },
        ],
        previewState: "ready",
        previewTitle: "Live preview · pay-41",
        previewNote: "End-to-end encrypted, opens only on your trusted devices",
        files: [
          { path: "src/pay/pay-button.tsx", add: 38, del: 12, status: "modified" },
          { path: "src/pay/use-pay-click.ts", add: 64, del: 0, status: "added" },
          { path: "tests/e2e/pay-safari.spec.ts", add: 40, del: 0, status: "added" },
        ],
        totalFiles: 6,
      },
      createdAt: 1_000,
      updatedAt: 1_000,
    };

    const { rerender } = render(
      <BotDecisionCard
        card={baseDelivery}
        onAnswer={onAnswer}
        onOpenTerminal={() => undefined}
        onOpenPreview={onOpenPreview}
        onWakePreview={onWakePreview}
        onOpenFileDiff={onOpenFileDiff}
        onOpenMedia={onOpenMedia}
      />,
    );

    // QA media click
    fireEvent.click(screen.getByRole("button", { name: "Safari · pay page" }));
    expect(onOpenMedia).toHaveBeenCalledWith("m1");

    // Ready Live Preview click
    fireEvent.click(screen.getByRole("button", { name: "Open preview" }));
    expect(onOpenPreview).toHaveBeenCalledTimes(1);

    // Clickable change list + "3 more files"
    fireEvent.click(screen.getByRole("button", { name: /src\/pay\/pay-button\.tsx/i }));
    expect(onOpenFileDiff).toHaveBeenCalledWith("src/pay/pay-button.tsx");
    fireEvent.click(screen.getByRole("button", { name: "3 more files" }));
    expect(onOpenFileDiff).toHaveBeenCalledWith(undefined);

    // Approve merge NEVER approves on bare Enter!
    const cardEl = screen.getByRole("region", { name: /To review #41/i });
    const approveBtn = screen.getByRole("button", { name: /Approve merge/i });
    fireEvent.keyDown(cardEl, { key: "Enter" });
    fireEvent.keyDown(approveBtn, { key: "Enter" });
    expect(onAnswer).not.toHaveBeenCalled();

    // Cmd+Enter approves merge explicitly
    fireEvent.keyDown(cardEl, { key: "Enter", metaKey: true });
    expect(onAnswer).toHaveBeenCalledWith({ decision: "approve_merge" });

    // Request changes submits structured note
    fireEvent.click(screen.getByRole("button", { name: /Request changes/i }));
    const noteInput = screen.getByRole("textbox", { name: /Requested changes/i });
    fireEvent.change(noteInput, { target: { value: "Add aria-busy attribute" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send$/i }));
    expect(onAnswer).toHaveBeenCalledWith({
      decision: "request_changes",
      note: "Add aria-busy attribute",
    });

    // Asleep Live Preview -> "Wake and preview"
    rerender(
      <BotDecisionCard
        card={{
          ...baseDelivery,
          payload: {
            ...baseDelivery.payload,
            previewState: "asleep",
            previewTitle: "Preview asleep",
            previewNote: "Cloud environment idle for 30 min; wakes in about 5 s",
          },
        }}
        onWakePreview={onWakePreview}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Wake and preview" }));
    expect(onWakePreview).toHaveBeenCalledTimes(1);

    // Unavailable Live Preview -> "Not previewable" with explicit reason and no open button
    rerender(
      <BotDecisionCard
        card={{
          ...baseDelivery,
          payload: {
            ...baseDelivery.payload,
            previewState: "unavailable",
            previewTitle: undefined,
            previewNote: "This change only touches build scripts; no runnable web service",
          },
        }}
      />,
    );
    expect(screen.getByText("Not previewable")).toBeDefined();
    expect(screen.getByText(/This change only touches build scripts/)).toBeDefined();
    expect(screen.queryByRole("button", { name: /preview/i })).toBeNull();
  });
});

describe("BotDecisionCard turn Error cards (decision 0122)", () => {
  const modelFailure: BotDecisionCardView = {
    id: "card_e_model",
    botId: "bot_1",
    kind: "error",
    status: "pending",
    version: 1,
    payload: {
      title: "Codex stopped before answering",
      summary: "Codex exited with code 1 before its first reply.",
      meta: "Turn ended",
      tried: [],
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
        onOpenTerminal={() => undefined}
      />,
    );

    expect(
      screen.getByRole("region", { name: "Failed Codex stopped before answering" }),
    ).toBeTruthy();
    expect(screen.getByText("Last output from codex")).toBeTruthy();
    expect(screen.getByText(/error: stream disconnected/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel task" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open terminal" })).toBeNull();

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
            tried: [],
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
            tried: [],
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
            tried: [],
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
