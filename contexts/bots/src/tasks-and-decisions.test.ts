import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrainEnginePort } from "@sigo/bot-tooling";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  BOT_MIGRATIONS,
  createBotFileStore,
  createBotService,
  createBotStore,
  type BotRunPort,
  type BotService,
} from "./server.ts";

let root: string;
let service: BotService | undefined;
let closeAll: (() => Promise<void>) | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-bots-tasks-"));
});

afterEach(async () => {
  await closeAll?.();
  closeAll = undefined;
  service = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function setupBots(options?: { now?: () => number }) {
  const sqlite = openNodeSqliteStore(join(root, "bots.sqlite"), { privateDir: true });
  runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
  const files = createBotFileStore(join(root, "bots"));
  const store = createBotStore(sqlite, files);

  const spawned: Array<{ runId: string; taskId: string; coreId: string; address: string }> = [];
  const sentInputs: Array<{ address: string; text: string }> = [];
  const sentKeys: Array<{ address: string; keys: readonly string[]; text?: string }> = [];
  const stopped: string[] = [];
  let seq = 0;

  const runPort: BotRunPort = {
    async spawnRun(input) {
      seq += 1;
      const address = `t${seq}`;
      spawned.push({ runId: input.runId, taskId: input.taskId, coreId: "core-local", address });
      return {
        coreId: "core-local",
        terminalAddress: address,
        command: input.command ?? "claude",
      };
    },
    async sendRunInput(input) {
      sentInputs.push({ address: input.terminal.address, text: input.text });
      return { sent: true };
    },
    async sendRunKeys(input) {
      sentKeys.push({
        address: input.terminal.address,
        keys: input.keys,
        ...(input.text !== undefined && { text: input.text }),
      });
      return { sent: true };
    },
    async stopRun(terminal) {
      stopped.push(terminal.address);
    },
    async readRunTail() {
      return ["line 1", "line 2"];
    },
  };

  const engine: BrainEnginePort = {
    async ensureBotSession() {},
    async configureBotSession() {},
    async deleteBotSession() {},
    async submitEvent(req) {
      return {
        operationId: req.operationId,
        async wait() {
          return { status: "done", answerText: "Acknowledged." };
        },
        async abort() {},
      };
    },
    async deliverToolSignal() {
      return true;
    },
    async listParkedTools() {
      return [];
    },
    async nextWakeAt() {
      return null;
    },
    async waitForIdle() {},
    async close() {},
  };

  service = createBotService({
    environmentId: "env-local",
    environmentName: "Test Mac",
    store,
    files,
    engine,
    model: { provider: "faux", modelId: "faux-1" },
    runPort,
    ...(options?.now && { now: options.now }),
  });

  closeAll = async () => {
    await service?.close();
    await engine.close();
    sqlite.close();
  };

  const created = await service.createBot({
    name: "Iris",
    preset: "issue-to-pr",
    avatar: { seed: 1, tone: 1 },
  });

  return { service, bot: created.bot, spawned, sentInputs, sentKeys, stopped };
}

describe("BotTask, Run delegation, DelegatedAnswer, Guardrail, and DecisionCard CAS", () => {
  test("creates numbered BotTasks, attaches multiple Runs, delegates routine prompts with Correct override, and escalates Guardrails & Questions", async () => {
    let clock = 100_000;
    const { service, bot, spawned, sentInputs, sentKeys } = await setupBots({ now: () => clock });

    expect(bot.autonomyLevel).toBe("routine_questions");
    expect(bot.guardrails.map((g) => g.id)).toEqual([
      "merge_main",
      "signin_2fa",
      "max_run_duration",
    ]);

    const t1 = await service.createTask({
      botId: bot.id,
      title: "Fix Safari pay button",
      acceptanceCriteria: ["Safari click opens modal"],
    });
    expect(t1.task.number).toBe(1);
    expect(t1.task.status).toBe("in_progress");
    expect(t1.task.activeTerminal?.address).toBe("t1");
    expect(spawned).toHaveLength(1);

    // Attach a second Run to the same BotTask.
    const secondRun = await service.startRunForTask(t1.task.id);
    if (!secondRun) throw new Error("Expected secondRun");
    expect(secondRun.task.attemptCount).toBe(2);
    expect(secondRun.run.terminalAddress).toBe("t2");

    // 1. Routine question -> auto-answered via DelegatedAnswer and logged inside collapsed activity summary.
    clock += 5_000;
    await service.handleRunInterruption({
      runId: secondRun.run.id,
      promptText: "Install missing dev dependency vitest and run tests? (y/n)",
      promptKey: "turn1:routine",
    });
    expect(sentInputs).toContainEqual({ address: "t2", text: "yes" });
    const delegated = service.listDelegatedAnswers(bot.id);
    expect(delegated).toHaveLength(1);
    const firstDelegated = delegated[0];
    if (!firstDelegated) throw new Error("Expected delegated answer");
    expect(firstDelegated.corrected).toBe(false);

    // Human clicks `Correct` -> sends override back to Run and marks delegated answer corrected.
    const corrected = await service.correctDelegatedAnswer({
      botId: bot.id,
      delegatedAnswerId: firstDelegated.id,
      correction: "No, use pnpm vitest already installed in workspace.",
    });
    expect(corrected?.delegatedAnswer.corrected).toBe(true);
    expect(corrected?.routedToTerminal).toBe(true);
    expect(sentInputs).toContainEqual({
      address: "t2",
      text: "No, use pnpm vitest already installed in workspace.",
    });

    // 2. Out-of-policy product question -> opens Question DecisionCard and moves task to needs_you.
    clock += 5_000;
    await service.handleRunInterruption({
      runId: secondRun.run.id,
      promptText: "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
      promptKey: "turn2:product",
      // As the agent's adapter reports its question tool (decision 0141): its own options and their keys.
      asked: {
        options: [
          { key: "1", label: "Only Safari", keys: ["1"] },
          { key: "2", label: "Both", keys: ["2"] },
          { key: "3", label: "Other reply…", keys: ["3"], typed: true },
        ],
      },
    });
    const qCards = service.listDecisionCards(bot.id).filter((c) => c.kind === "question");
    expect(qCards).toHaveLength(1);
    const questionCard = qCards[0];
    if (!questionCard) throw new Error("Expected question card");
    expect(questionCard.status).toBe("pending");
    expect(service.getBot(bot.id)?.bot.needsYouCount).toBe(1);

    // Answer Question card via optimistic CAS; second device loses CAS cleanly.
    const win = await service.answerDecisionCard(
      {
        botId: bot.id,
        cardId: questionCard.id,
        expectedVersion: questionCard.version,
        answer: { kind: "option", optionKey: "1", label: "Only Safari" },
        deviceLabel: "iPhone",
      },
      "iPhone",
    );
    expect(win.ok).toBe(true);
    // The agent's own key is pressed, not typed as text.
    expect(sentKeys).toContainEqual({ address: "t2", keys: ["1"] });

    const lose = await service.answerDecisionCard(
      {
        botId: bot.id,
        cardId: questionCard.id,
        expectedVersion: questionCard.version,
        answer: { kind: "option", optionKey: "2", label: "Both" },
        deviceLabel: "MacBook Pro",
      },
      "MacBook Pro",
    );
    expect(lose).toMatchObject({
      ok: false,
      reason: "already_settled",
      card: expect.objectContaining({ answeredBy: "iPhone" }),
    });

    // A quoted reply on a settled card routes straight to the active Run.
    const replyRes = await service.replyToDecisionCard({
      botId: bot.id,
      cardId: questionCard.id,
      text: "Check Safari 17 specifically first.",
      operationId: "op_quote_1",
    });
    expect(replyRes.routedToTerminal).toBe(true);
    expect(sentInputs).toContainEqual({
      address: "t2",
      text: "Check Safari 17 specifically first.",
    });

    // 3. Even under `all_except_guardrails`, default Guardrails still escalate to Guardrail DecisionCard!
    service.updatePolicy({ botId: bot.id, autonomyLevel: "all_except_guardrails" });
    clock += 5_000;
    await service.handleRunInterruption({
      runId: secondRun.run.id,
      promptText: "Run `git merge origin/main && git push origin main`?",
      promptKey: "turn3:merge_main",
      asked: {
        options: [
          { key: "1", label: "Yes", keys: ["1"] },
          { key: "esc", label: "No", keys: ["esc"] },
        ],
      },
    });
    const gCards = service.listDecisionCards(bot.id).filter((c) => c.kind === "guardrail");
    expect(gCards).toHaveLength(1);
    const guardrailCard = gCards[0];
    if (!guardrailCard) throw new Error("Expected guardrail card");
    expect(guardrailCard.payload.ruleId).toBe("merge_main");
    // Approving presses the agent's own `Yes`; declining presses Esc, then types the note.
    expect(guardrailCard.payload).toMatchObject({ approveKeys: ["1"], declineKeys: ["esc"] });
    expect(service.listInboxEntries().map((e) => [e.taskNumber, e.inboxGroup])).toEqual([
      [1, "attention"],
    ]);

    // Canceling the task invalidates pending Guardrail cards as stale/superseded.
    await service.updateTask({ botId: bot.id, taskId: t1.task.id, action: "cancel" });
    const afterCancel = service.listDecisionCards(bot.id).find((c) => c.id === guardrailCard.id);
    expect(afterCancel?.status).toBe("superseded");
    expect(service.listInboxEntries()).toHaveLength(0);
  });

  test("a quoted reply to an open question answers it through the agent's Other option", async () => {
    const { service, bot, sentKeys } = await setupBots();
    const { task } = await service.createTask({ botId: bot.id, title: "Fix Safari pay button" });
    const started = await service.startRunForTask(task.id);
    if (!started) throw new Error("Expected a Run");
    await service.handleRunInterruption({
      runId: started.run.id,
      promptText: "Fix only Safari this time, or both?",
      promptKey: "turn1:product",
      asked: {
        options: [
          { key: "1", label: "Only Safari", keys: ["1"] },
          { key: "2", label: "Other reply…", keys: ["2"], typed: true },
        ],
      },
    });
    const card = service.listDecisionCards(bot.id).find((c) => c.kind === "question");
    if (!card) throw new Error("Expected question card");

    const reply = await service.replyToDecisionCard(
      { botId: bot.id, cardId: card.id, text: "Safari 17 first", operationId: "op_quote_open" },
      "iPhone",
    );
    expect(reply.routedToTerminal).toBe(true);
    expect(sentKeys).toContainEqual({ address: "t2", keys: ["2"], text: "Safari 17 first" });
    expect(service.listDecisionCards(bot.id).find((c) => c.id === card.id)).toMatchObject({
      status: "answered",
      answeredBy: "iPhone",
    });
  });

  test("retries transient Run failures automatically before escalating to Error DecisionCard, and enforces max single-run duration guardrail", async () => {
    let clock = 1_000_000;
    const { service, bot, spawned, stopped } = await setupBots({ now: () => clock });

    const t1 = await service.createTask({
      botId: bot.id,
      title: "Upgrade vite to 7.2",
    });
    expect(spawned).toHaveLength(1);
    const run1 = spawned[0];
    if (!run1) throw new Error("Expected run1");

    // First failure -> auto-retry (retryCount 1/2), spawns run2, no Error card yet.
    clock += 3_000;
    await service.handleRunFailure({
      runId: run1.runId,
      reason: "ERR_REQUIRE_ESM in vite-plugin-pwa",
    });
    expect(spawned).toHaveLength(2);
    expect(service.listDecisionCards(bot.id)).toHaveLength(0);

    // Second failure -> auto-retry (retryCount 2/2), spawns run3, still no Error card.
    clock += 3_000;
    const run2 = spawned[1];
    if (!run2) throw new Error("Expected run2");
    await service.handleRunFailure({
      runId: run2.runId,
      reason: "ERR_REQUIRE_ESM after reinstall",
    });
    expect(spawned).toHaveLength(3);
    expect(service.listDecisionCards(bot.id)).toHaveLength(0);

    // Third failure -> retries exhausted -> escalates to Error DecisionCard.
    clock += 3_000;
    const run3 = spawned[2];
    if (!run3) throw new Error("Expected run3");
    await service.handleRunFailure({
      runId: run3.runId,
      reason: "Type check failed with vite-plugin-pwa 0.20-beta",
      logRef: "task-1/build.log · line 218",
    });
    const errorCards = service.listDecisionCards(bot.id).filter((c) => c.kind === "error");
    expect(errorCards).toHaveLength(1);
    const errorCard = errorCards[0];
    if (!errorCard) throw new Error("Expected error card");
    expect(errorCard.payload.tried).toHaveLength(3);
    expect(service.listTasks(bot.id)[0]?.status).toBe("needs_you");

    // Choosing "Try another direction..." spawns a fresh Run and returns task to in_progress.
    const retryRes = await service.answerDecisionCard({
      botId: bot.id,
      cardId: errorCard.id,
      expectedVersion: errorCard.version,
      answer: { decision: "retry_direction", instruction: "Replace vite-plugin-pwa with workbox." },
    });
    expect(retryRes.ok).toBe(true);
    expect(spawned).toHaveLength(4);
    expect(service.listTasks(bot.id)[0]?.status).toBe("in_progress");

    // Advance clock past max_run_duration (2 hours) -> duration guardrail fires!
    clock += 2 * 60 * 60 * 1000 + 10_000;
    await service.checkActiveRunDurations();
    const durationCards = service
      .listDecisionCards(bot.id)
      .filter((c) => c.kind === "guardrail" && c.payload.ruleId === "max_run_duration");
    expect(durationCards).toHaveLength(1);

    // Cancel task stops active terminal.
    const run4 = spawned[3];
    if (!run4) throw new Error("Expected run4");
    await service.updateTask({ botId: bot.id, taskId: t1.task.id, action: "cancel" });
    expect(stopped).toContain(run4.address);
  });
});
