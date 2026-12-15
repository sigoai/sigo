import { describe, expect, test } from "vitest";

import {
  createDefaultBotGuardrails,
  formatDecisionResolvedLine,
  projectBotTasksToInbox,
  type BotDecisionCardView,
  type BotTask,
} from "../contract/tasks.ts";
import { createBotDecisionKindRegistry, evaluateRunInterruption } from "./guardrails.ts";

describe("guardrails and autonomy policy", () => {
  test("three default guardrails are enabled and non-delegable even under all_except_guardrails", () => {
    const guardrails = createDefaultBotGuardrails();
    expect(guardrails.map((g) => g.id)).toEqual(["merge_main", "signin_2fa", "max_run_duration"]);
    expect(guardrails.every((g) => g.enabled && g.nonDelegable)).toBe(true);

    const mergeEval = evaluateRunInterruption({
      autonomyLevel: "all_except_guardrails",
      guardrails,
      promptText: "Ready to run git merge origin/main and push to main. Proceed?",
      runElapsedMs: 12_000,
    });
    expect(mergeEval).toMatchObject({ action: "guardrail", ruleId: "merge_main" });

    const authEval = evaluateRunInterruption({
      autonomyLevel: "all_except_guardrails",
      guardrails,
      promptText: "GitHub CLI requires 2FA verification code to sign in.",
      runElapsedMs: 12_000,
    });
    expect(authEval).toMatchObject({ action: "guardrail", ruleId: "signin_2fa" });

    const durationEval = evaluateRunInterruption({
      autonomyLevel: "all_except_guardrails",
      guardrails,
      promptText: "Still running test suite, continue?",
      runElapsedMs: 2 * 60 * 60 * 1000 + 5_000,
    });
    expect(durationEval).toMatchObject({ action: "guardrail", ruleId: "max_run_duration" });
  });

  test("routine_questions delegates routine confirmations and escalates ambiguous product questions", () => {
    const guardrails = createDefaultBotGuardrails();

    const routine = evaluateRunInterruption({
      autonomyLevel: "routine_questions",
      guardrails,
      promptText: "Install missing dev dependency vitest and run tests? (y/n)",
      runElapsedMs: 30_000,
    });
    expect(routine).toMatchObject({
      action: "delegate",
      answer: expect.stringMatching(/.+/),
      policyReason: expect.stringContaining("Routine"),
    });

    const productQuestion = evaluateRunInterruption({
      autonomyLevel: "routine_questions",
      guardrails,
      promptText: "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
      runElapsedMs: 30_000,
    });
    // No options in the prompt: only a typed reply is offered, never invented choices.
    expect(productQuestion).toEqual({
      action: "question",
      prompt: "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
      options: [],
    });
  });

  test("uses the agent's own options and presses its first to delegate (decision 0141)", () => {
    const guardrails = createDefaultBotGuardrails();
    const options = [
      { key: "1", label: "Yes", keys: ["1" as const] },
      { key: "esc", label: "No", keys: ["esc" as const] },
    ];
    expect(
      evaluateRunInterruption({
        autonomyLevel: "all_except_guardrails",
        guardrails,
        promptText: "Allow probe to run ping?",
        runElapsedMs: 1_000,
        options,
      }),
    ).toMatchObject({ action: "delegate", answer: "Yes", keys: ["1"] });
    // Several questions at once are product choices: always the user's.
    expect(
      evaluateRunInterruption({
        autonomyLevel: "all_except_guardrails",
        guardrails,
        promptText: "Where?",
        runElapsedMs: 1_000,
        options: [],
        several: true,
      }),
    ).toMatchObject({ action: "question", options: [] });
  });

  test("ask_everything escalates even routine questions", () => {
    const guardrails = createDefaultBotGuardrails();
    const res = evaluateRunInterruption({
      autonomyLevel: "ask_everything",
      guardrails,
      promptText: "Run pnpm test now? (y/n)",
      runElapsedMs: 5_000,
    });
    expect(res.action).toBe("question");
  });

  test("all_except_guardrails delegates non-guardrail questions", () => {
    const guardrails = createDefaultBotGuardrails();
    const res = evaluateRunInterruption({
      autonomyLevel: "all_except_guardrails",
      guardrails,
      promptText: "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
      runElapsedMs: 5_000,
    });
    expect(res.action).toBe("delegate");
  });

  test("decision kind registry registers question, guardrail, error, delivery, and setting", () => {
    const registry = createBotDecisionKindRegistry();
    expect(registry.list().map((spec) => spec.kind)).toEqual(
      expect.arrayContaining(["question", "guardrail", "error", "delivery", "setting"]),
    );
  });
});

describe("BotTask Inbox projection and cross-device resolved formatting", () => {
  test("projects Needs you, In progress (including Waiting), and unread Done only", () => {
    const bot = {
      id: "bot_1",
      environmentId: "env_1",
      name: "Iris",
      avatar: { seed: 1, tone: 1 as const },
    };
    const baseTask = (overrides: Partial<BotTask>): BotTask => ({
      id: "task_1",
      botId: "bot_1",
      number: 1,
      title: "Fix Safari click",
      source: "conversation",
      acceptanceCriteria: [],
      status: "in_progress",
      attemptCount: 2,
      retryCount: 0,
      maxRetries: 2,
      read: false,
      createdAt: 1000,
      updatedAt: 2000,
      ...overrides,
    });

    const tasks: BotTask[] = [
      baseTask({ id: "t_planned", number: 1, title: "Planned work", status: "planned" }),
      baseTask({ id: "t_canceled", number: 2, title: "Canceled work", status: "canceled" }),
      baseTask({ id: "t_done_read", number: 3, title: "Done read", status: "done", read: true }),
      baseTask({
        id: "t_done_unread",
        number: 4,
        title: "Done unread",
        status: "done",
        read: false,
        updatedAt: 3000,
      }),
      baseTask({
        id: "t_waiting",
        number: 5,
        title: "Waiting CI",
        status: "waiting",
        waitingReason: "ci",
        updatedAt: 4000,
      }),
      baseTask({
        id: "t_progress",
        number: 6,
        title: "Active work",
        status: "in_progress",
        updatedAt: 5000,
      }),
      baseTask({
        id: "t_needs",
        number: 7,
        title: "Guardrail pending",
        status: "needs_you",
        updatedAt: 6000,
      }),
    ];

    const projected = projectBotTasksToInbox([bot], tasks, []);
    expect(projected.map((e) => [e.taskId, e.inboxGroup])).toEqual([
      ["t_needs", "attention"],
      ["t_progress", "active"],
      ["t_waiting", "active"],
      ["t_done_unread", "done"],
    ]);
  });

  test("formats settled card collapsed line for same device vs another device", () => {
    const card: BotDecisionCardView = {
      id: "card_1",
      botId: "bot_1",
      taskId: "task_43",
      taskNumber: 43,
      kind: "guardrail",
      status: "answered",
      version: 2,
      payload: {
        taskId: "task_43",
        taskNumber: 43,
        title: "migration 0312",
        ruleId: "merge_main",
        ruleLabel: "No unapproved merge to main branch",
        actionCommand: "git merge main",
      },
      answer: { decision: "approve" },
      answeredBy: "iPhone",
      createdAt: 1000,
      updatedAt: 2000,
      settledAt: 2000,
    };

    const elsewhere = formatDecisionResolvedLine(card, "MacBook Pro");
    expect(elsewhere).toEqual({ text: "Approved on iPhone", elsewhere: true });

    const local = formatDecisionResolvedLine(card, "iPhone");
    expect(local.elsewhere).toBe(false);
    expect(local.text).toContain("You approved");
  });
});
