import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  answerDecisionCard,
  correctDelegatedAnswer,
  createBot,
  createBotTask,
  getBot,
  listBotInbox,
  listBotTasks,
  replyDecisionCard,
  updateBotPolicy,
  updateBotTask,
  type BotApiTransport,
} from "@sigo/bots/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

const hc = process.env.SIGO_TEST_HC;

let root: string;
let assets: string;
const running: HostDaemon[] = [];
const stopCores: Array<() => void> = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-bot-runs-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><html><head></head><body></body></html>",
  );
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
  writeFileSync(
    join(assets, "_headers"),
    "/*\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'\n",
  );
});

afterEach(async () => {
  for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
  for (const stopCore of stopCores.splice(0)) {
    try {
      stopCore();
    } catch {
      // Core may already have stopped.
    }
  }
  rmSync(root, { recursive: true, force: true });
});

async function startTestHostDaemon(coreSocket: string) {
  const stateDirectory = join(root, "state");
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [coreSocket],
    port: 0,
    webAssets: assets,
  });
  if (started.kind !== "started") throw new Error("Host daemon failed to start.");
  running.push(started.hostDaemon);

  const launchUrl = started.hostDaemon.localWorkbenchUrl();
  const origin = launchUrl.origin;
  const token = launchUrl.searchParams.get("token");
  if (!token) throw new Error("Missing launch token.");

  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  expect(exchange.status).toBe(200);
  const cookie = exchange.headers.get("set-cookie")?.split(";")[0] ?? "";

  const transport: BotApiTransport = {
    async postJson(path, body, signal) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      }
      return response.json();
    },
    openStream(path, body, signal) {
      return fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
    },
  };

  async function postRaw(path: string, body: Record<string, unknown> = {}) {
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  return { hostDaemon: started.hostDaemon, transport, postRaw, stateDirectory };
}

function startIsolatedCore(socketPath: string) {
  const coreRoot = join(root, "core-home");
  mkdirSync(coreRoot, { recursive: true });
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: coreRoot,
    HC_SOCKET: socketPath,
    XDG_RUNTIME_DIR: coreRoot,
    XDG_CONFIG_HOME: coreRoot,
    XDG_STATE_HOME: coreRoot,
    XDG_DATA_HOME: coreRoot,
    XDG_CACHE_HOME: coreRoot,
  };
  const runHc = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: coreRoot, encoding: "utf8", timeout: 15_000 });
  runHc("server", "start");
  stopCores.push(() => {
    runHc("server", "stop");
  });
  return { runHc, coreRoot };
}

describe("Host daemon Bot task HTTP routes and real herdr-core Run supervision (SIGO-372)", () => {
  test("creates numbered BotTasks, updates autonomy policy, projects Bot Inbox, and cancels tasks via Host daemon API", async () => {
    const { transport } = await startTestHostDaemon(join(root, "missing-core.sock"));
    const createdBot = await createBot(transport, {
      name: "Iris",
      preset: "issue-to-pr",
      avatar: { seed: 1, tone: 1 },
    });
    expect(createdBot.bot.autonomyLevel).toBe("routine_questions");
    expect(createdBot.bot.guardrails).toHaveLength(3);

    const task1 = await createBotTask(transport, {
      botId: createdBot.bot.id,
      title: "Fix Safari pay button",
      acceptanceCriteria: ["Pay modal opens on Safari"],
      startSession: false,
    });
    expect(task1.task.number).toBe(1);
    expect(task1.task.status).toBe("planned");
    // Planned tasks are omitted from Inbox (Decision 0049).
    const inboxPlanned = await listBotInbox(transport);
    expect(inboxPlanned.entries).toHaveLength(0);

    // Move task1 to in_progress -> appears in Inbox under `active`.
    await updateBotTask(transport, {
      botId: createdBot.bot.id,
      taskId: task1.task.id,
      action: "set_status",
      status: "in_progress",
    });
    const inboxActive = await listBotInbox(transport);
    expect(inboxActive.entries).toHaveLength(1);
    expect(inboxActive.entries[0]?.inboxGroup).toBe("active");

    // Update autonomy policy and verify default guardrails remain non-delegable.
    const policy = await updateBotPolicy(transport, {
      botId: createdBot.bot.id,
      autonomyLevel: "all_except_guardrails",
    });
    expect(policy.bot.autonomyLevel).toBe("all_except_guardrails");
    expect(policy.bot.guardrails.every((g) => g.nonDelegable)).toBe(true);

    // Cancel task -> disappears from Inbox.
    await updateBotTask(transport, {
      botId: createdBot.bot.id,
      taskId: task1.task.id,
      action: "cancel",
    });
    const inboxAfterCancel = await listBotInbox(transport);
    expect(inboxAfterCancel.entries).toHaveLength(0);
  });

  test.skipIf(!hc)(
    "real isolated herdr-core: intercepts OSC 7501 Needs you for DelegatedAnswer + Correct, enforces non-delegable Guardrail with CAS, keeps raw terminal Inbox clean, and escalates Error after retries",
    async () => {
      const socket = join(root, "core.sock");
      startIsolatedCore(socket);
      const { transport, postRaw } = await startTestHostDaemon(socket);

      const createdBot = await createBot(transport, {
        name: "Iris",
        preset: "issue-to-pr",
        avatar: { seed: 1, tone: 1 },
      });

      const transcriptFile = join(root, "pty-transcript.txt");
      const agentScript = join(root, "fake-agent.py");
      writeFileSync(
        agentScript,
        [
          "import base64, sys, time",
          `log = open(${JSON.stringify(transcriptFile)}, "a", buffering=1)`,
          "b = lambda text: base64.b64encode(text.encode()).decode()",
          "def osc(state, msg=None, kind=None):",
          '    parts = ["app=claude", "state=" + state]',
          '    if kind: parts.append("kind=" + kind)',
          '    if msg: parts.append("msg=" + b(msg))',
          '    sys.stdout.write("\\x1b]7501;" + ":".join(parts) + "\\x1b\\\\")',
          "    sys.stdout.flush()",
          'osc("working", "Starting task")',
          "time.sleep(0.2)",
          'osc("blocked", "Install missing dev dependency vitest and run tests? (y/n)", "question")',
          "line1 = sys.stdin.readline().strip()",
          'log.write("STEP1=" + line1 + "\\n")',
          'osc("working", "Running tests")',
          "time.sleep(0.2)",
          'osc("blocked", "Ready to run git merge origin/main and push to main?", "question")',
          "line2 = sys.stdin.readline().strip()",
          'log.write("STEP2=" + line2 + "\\n")',
          "line3 = sys.stdin.readline().strip()",
          'log.write("STEP3=" + line3 + "\\n")',
          'osc("done", "Finished")',
          "time.sleep(0.1)",
          "sys.exit(0)",
        ].join("\n"),
        "utf8",
      );

      // 1. Launch BotTask #1 inside real isolated herdr-core.
      const task1 = await createBotTask(transport, {
        botId: createdBot.bot.id,
        title: "Fix Safari pay button",
        command: `python3 -u ${JSON.stringify(agentScript)}`,
        cwd: root,
      });
      expect(task1.task.number).toBe(1);
      expect(task1.task.activeTerminal).toBeDefined();

      // 2. Routine question is auto-answered via DelegatedAnswer, and then merge_main triggers a Guardrail card!
      await expect
        .poll(
          async () => {
            const detail = await getBot(transport, createdBot.bot.id);
            const hasDelegated = detail.delegatedAnswers.length >= 1;
            const hasGuardrail = detail.decisionCards.some(
              (card) => card.kind === "guardrail" && card.status === "pending",
            );
            return hasDelegated && hasGuardrail;
          },
          { timeout: 15_000, interval: 150 },
        )
        .toBe(true);

      const detail = await getBot(transport, createdBot.bot.id);
      const delegated = detail.delegatedAnswers[0];
      if (!delegated) throw new Error("Expected delegated answer");
      const guardrailCard = detail.decisionCards.find(
        (card) => card.kind === "guardrail" && card.status === "pending",
      );
      if (!guardrailCard || guardrailCard.kind !== "guardrail") {
        throw new Error("Expected pending guardrail card");
      }
      expect(guardrailCard.payload.ruleId).toBe("merge_main");
      expect(detail.bot.needsYouCount).toBe(1);

      // Bot-managed Run terminal must NOT appear as a separate raw terminal row in /api/inbox!
      const rawInbox = await postRaw("/api/inbox");
      expect(rawInbox.status).toBe(200);
      const rawEntries = (rawInbox.body as { entries: Array<{ reference: { address: string } }> })
        .entries;
      expect(
        rawEntries.some((entry) => entry.reference.address === task1.task.activeTerminal?.address),
      ).toBe(false);

      // Bot Inbox projects exactly 1 row for BotTask #1 under `attention` (`Needs you`).
      const botInbox = await listBotInbox(transport);
      expect(botInbox.entries).toHaveLength(1);
      expect(botInbox.entries[0]?.inboxGroup).toBe("attention");
      expect(botInbox.entries[0]?.pendingCard?.id).toBe(guardrailCard.id);

      // 3. Quoted reply on Guardrail card routes directly to the live PTY!
      const quoted = await replyDecisionCard(transport, {
        botId: createdBot.bot.id,
        cardId: guardrailCard.id,
        text: "double-check staging first",
        operationId: "op_real_quote_1",
      });
      expect(quoted.routedToTerminal).toBe(true);

      // 4. Approve Guardrail via optimistic CAS from "iPhone"; second device loses CAS!
      const approved = await answerDecisionCard(transport, {
        botId: createdBot.bot.id,
        cardId: guardrailCard.id,
        expectedVersion: guardrailCard.version,
        answer: { decision: "approve" },
        deviceLabel: "iPhone",
      });
      expect(approved.ok).toBe(true);

      const duplicate = await answerDecisionCard(transport, {
        botId: createdBot.bot.id,
        cardId: guardrailCard.id,
        expectedVersion: guardrailCard.version,
        answer: { decision: "approve" },
        deviceLabel: "MacBook Pro",
      });
      expect(duplicate).toMatchObject({
        ok: false,
        reason: "already_settled",
        card: expect.objectContaining({ answeredBy: "iPhone" }),
      });

      // Correct the earlier delegated answer (records correction in bots.sqlite & activity summary).
      const corrected = await correctDelegatedAnswer(transport, {
        botId: createdBot.bot.id,
        delegatedAnswerId: delegated.id,
        correction: "Use workspace vitest only.",
      });
      expect(corrected.delegatedAnswer.corrected).toBe(true);

      // Wait for real PTY to receive all lines and exit 0 -> task transitions to unread `done`.
      await expect
        .poll(
          async () => {
            if (!existsSync(transcriptFile)) return "";
            return readFileSync(transcriptFile, "utf8");
          },
          { timeout: 10_000, interval: 150 },
        )
        .toContain("STEP3=y");

      const transcript = readFileSync(transcriptFile, "utf8");
      expect(transcript).toContain("STEP1=yes");
      expect(transcript).toContain("STEP2=double-check staging first");
      expect(transcript).toContain("STEP3=y");

      await expect
        .poll(
          async () => {
            const list = await listBotTasks(transport, createdBot.bot.id);
            return list.tasks.find((t) => t.id === task1.task.id)?.status;
          },
          { timeout: 10_000, interval: 150 },
        )
        .toBe("done");

      // 5. Failing Run command auto-retries twice and escalates to Error DecisionCard.
      const failingTask = await createBotTask(transport, {
        botId: createdBot.bot.id,
        title: "Upgrade vite to 7.2",
        command: "exit 2",
        cwd: root,
      });
      expect(failingTask.task.number).toBe(2);

      await expect
        .poll(
          async () => {
            const list = await listBotTasks(transport, createdBot.bot.id);
            return list.decisionCards.some(
              (card) =>
                card.kind === "error" &&
                card.taskId === failingTask.task.id &&
                card.status === "pending",
            );
          },
          { timeout: 15_000, interval: 200 },
        )
        .toBe(true);

      const finalList = await listBotTasks(transport, createdBot.bot.id);
      const errCard = finalList.decisionCards.find(
        (card) => card.kind === "error" && card.taskId === failingTask.task.id,
      );
      expect(errCard?.kind).toBe("error");
      expect(errCard?.kind === "error" ? errCard.payload.tried.length : 0).toBeGreaterThanOrEqual(
        2,
      );
    },
    45_000,
  );
});
