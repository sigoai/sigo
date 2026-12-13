import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  answerDecisionCard,
  createBot,
  getBot,
  sendBotMessage,
  stopBotTurn,
  type BotApiTransport,
} from "@sigo/bots/client";
import {
  botReplyText,
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotDecisionCardView,
  type GetBotResponse,
} from "@sigo/bots/contract";
import {
  detectCliAgents,
  updateModelSlots,
  upsertModelCredential,
} from "@sigo/model-access/client";
import { codingPlanTarget } from "@sigo/model-access/contract";
import type { LoginShellPort } from "@sigo/model-access/server";
import type {
  CliSubprocessEvent,
  CliSubprocessPort,
  CliSubprocessRequest,
} from "@sigo/pi-brain-adapter";
import { createRoutine, runRoutineNow, type RoutineApiTransport } from "@sigo/routines/client";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { startHostDaemon, type HostDaemon, type HostDaemonOptions } from "../src/daemon.ts";
import { createFakeCodingPlan, fakeLoginShell } from "./fake-coding-plan.ts";

/** One scripted coding plan behavior per brain call. */
type Script =
  | { readonly kind: "reply"; readonly text: string }
  | {
      readonly kind: "exit";
      readonly exitCode: number;
      readonly stderrTail: readonly string[];
    }
  | { readonly kind: "silent" }
  | { readonly kind: "stall_after_text"; readonly text: string };

interface ScriptedCodingPlan {
  readonly port: CliSubprocessPort;
  readonly requests: CliSubprocessRequest[];
  /** Calls whose subprocess was told to stop (abort signal fired). */
  readonly terminated: CliSubprocessRequest[];
  queue(...scripts: readonly Script[]): void;
}

function waitForAbort(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!signal) return;
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function createScriptedCodingPlan(): ScriptedCodingPlan {
  const requests: CliSubprocessRequest[] = [];
  const terminated: CliSubprocessRequest[] = [];
  const scripts: Script[] = [];
  return {
    requests,
    terminated,
    queue(...next) {
      scripts.push(...next);
    },
    port: {
      async *invoke(request): AsyncIterable<CliSubprocessEvent> {
        requests.push(request);
        const script = scripts.shift() ?? { kind: "reply", text: "ok" };
        if (script.kind === "reply") {
          yield { kind: "text_delta", delta: script.text };
          yield { kind: "done", stopReason: "stop" };
          return;
        }
        if (script.kind === "exit") {
          yield {
            kind: "error",
            code: "process_error",
            message: `codex exited with code ${script.exitCode}`,
            exitCode: script.exitCode,
            stderrTail: script.stderrTail,
          };
          return;
        }
        if (script.kind === "stall_after_text") {
          yield { kind: "text_delta", delta: script.text };
        }
        await waitForAbort(request.signal);
        terminated.push(request);
        yield { kind: "error", code: "aborted", message: "CLI brain turn aborted." };
      },
    },
  };
}

let root: string;
let assets: string;
const running: HostDaemon[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-bot-turns-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><html><head></head><body></body></html>",
  );
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
});

afterEach(async () => {
  for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
  rmSync(root, { recursive: true, force: true });
});

async function startTestHostDaemon(options: {
  readonly codingPlan: ScriptedCodingPlan;
  readonly deadlines?: HostDaemonOptions["botTurnDeadlines"];
  readonly loginShell?: LoginShellPort;
  readonly fetchFn?: typeof globalThis.fetch;
}) {
  const stateDirectory = join(root, "state");
  const discovery = createFakeCodingPlan({ installed: ["codex"] });
  const loginShell = options.loginShell ?? discovery.loginShell;
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    modelAccess: {
      loginShell,
      cliSubprocess: options.codingPlan.port,
      ...(options.fetchFn !== undefined && {
        fetchFn: options.fetchFn,
        lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
      }),
    },
    ...(options.deadlines !== undefined && { botTurnDeadlines: options.deadlines }),
  });
  if (started.kind !== "started") throw new Error("Host daemon failed to start.");
  running.push(started.hostDaemon);
  const hostDaemon = started.hostDaemon;

  const launchUrl = hostDaemon.localWorkbenchUrl();
  const origin = launchUrl.origin;
  const token = launchUrl.searchParams.get("token");
  if (!token) throw new Error("Expected local owner launch token.");
  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  const cookie = exchange.headers.get("set-cookie")?.split(";")[0] ?? "";

  const baseTransport: BotApiTransport = {
    async postJson(path, body, signal) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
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
  const transport = baseTransport;
  const post = (path: string, body: unknown) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
      body: JSON.stringify(body),
    });
  async function stop() {
    running.splice(running.indexOf(hostDaemon), 1);
    await hostDaemon.stop();
  }
  return { transport, stateDirectory, stop, post };
}

function errorCards(detail: GetBotResponse): BotDecisionCardView[] {
  return detail.decisionCards.filter((card) => card.kind === "error");
}

async function waitForErrorCard(transport: BotApiTransport, botId: string) {
  await expect
    .poll(async () => errorCards(await getBot(transport, botId)).length, { timeout: 10_000 })
    .toBeGreaterThan(0);
  const card = errorCards(await getBot(transport, botId))[0];
  if (card?.kind !== "error") throw new Error("Expected an Error card.");
  return card;
}

const turnLogLineSchema = z.object({
  event: z.literal("bot_turn"),
  botId: z.string(),
  turnId: z.string(),
  kind: z.string().optional(),
  status: z.string(),
  modelSlot: z.string().optional(),
  modelSource: z.string().optional(),
  executable: z.string().optional(),
  exitCode: z.number().optional(),
  stderrTail: z.array(z.string()).optional(),
  firstEventLatencyMs: z.number().optional(),
  failureCode: z.string().optional(),
});

function readTurnLog(stateDirectory: string) {
  const path = join(stateDirectory, "logs", "bot-turns.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => turnLogLineSchema.parse(JSON.parse(line)));
}

async function createTestRoutine(transport: RoutineApiTransport, botId: string) {
  const created = await createRoutine(transport, {
    botId,
    name: "Morning triage",
    instructions: "Summarize open priorities concisely.",
    trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
    modelSlot: "routineCheap",
    cooldownMs: 300_000,
  });
  return created.routine.id;
}

/**
 * A custom endpoint that passes the tool probe, then answers turns by `turn`: hold the request open
 * until it is aborted (`silent`), or stream one text chunk and then go quiet (`stall_after_text`).
 */
function hangingEndpoint(turn: "silent" | "stall_after_text") {
  const aborted: string[] = [];
  const fetchFn: typeof globalThis.fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.includes("sigo_probe_echo")) {
      return Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              tool_calls: [
                {
                  id: "call_probe",
                  type: "function",
                  function: { name: "sigo_probe_echo", arguments: '{"ping":"ok"}' },
                },
              ],
            },
          },
        ],
      });
    }
    const signal = init?.signal ?? undefined;
    const onAbort = () => aborted.push(turn);
    if (turn === "silent") {
      await waitForAbort(signal);
      onAbort();
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = {
          choices: [{ index: 0, delta: { role: "assistant", content: "Thinking" } }],
        };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        signal?.addEventListener("abort", () => {
          onAbort();
          controller.error(new DOMException("The operation was aborted.", "AbortError"));
        });
      },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  };
  return { fetchFn, aborted };
}

async function selectCustomEndpoint(transport: BotApiTransport, botId: string) {
  const saved = await upsertModelCredential(transport, {
    label: "Gateway",
    provider: "custom",
    mode: "custom_https",
    apiKey: "sk-live-secret-key-abcd",
    baseUrl: "https://api.example.com/v1",
    modelId: "gateway-model",
  });
  await updateModelSlots(transport, {
    botId,
    brain: {
      mode: "custom_https",
      provider: "custom",
      modelId: "gateway-model",
      credentialId: saved.credential.id,
    },
  });
}

async function createTestBot(transport: BotApiTransport) {
  const created = await createBot(transport, {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 3, tone: 1 },
  });
  return created.bot.id;
}

describe("Bot turn lifecycle (ADR-0057)", () => {
  test("Stop cancels an API key request after the stream subscriber disconnects", async () => {
    const endpoint = hangingEndpoint("stall_after_text");
    const env = await startTestHostDaemon({
      codingPlan: createScriptedCodingPlan(),
      fetchFn: endpoint.fetchFn,
    });
    const botId = await createTestBot(env.transport);
    await selectCustomEndpoint(env.transport, botId);
    const { turnId } = await sendBotMessage(env.transport, {
      botId,
      text: "Start",
      operationId: "stop-api-key",
    });
    const subscriber = new AbortController();
    const stream = await env.transport.openStream(
      BOT_API_PATHS.stream,
      { botId, protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION },
      subscriber.signal,
    );
    expect(stream.ok).toBe(true);
    await stream.body?.getReader().read();
    subscriber.abort();
    await expect
      .poll(async () => botReplyText((await getBot(env.transport, botId)).activeTurn?.parts ?? []))
      .toBe("Thinking");
    expect(endpoint.aborted).toEqual([]);

    const stop = { botId, turnId };
    await expect(stopBotTurn(env.transport, stop)).resolves.toEqual({ status: "stopped" });
    expect(endpoint.aborted).toEqual(["stall_after_text"]);
    await expect(stopBotTurn(env.transport, stop)).resolves.toEqual({ status: "noop" });
    const detail = await getBot(env.transport, botId);
    expect(detail.activeTurn).toBeNull();
    expect(detail.items.slice(-2)).toMatchObject([
      { kind: "assistant_message", turnId, parts: [{ kind: "text", text: "Thinking" }] },
      { kind: "system_notice", code: "stopped", text: "Stopped" },
    ]);
  });

  test("a coding plan that exits with an error ends the turn with an Error card, not an assistant message", async () => {
    const codingPlan = createScriptedCodingPlan();
    codingPlan.queue({
      kind: "exit",
      exitCode: 1,
      stderrTail: ["error: stream disconnected", "error: Codex exited (code 1)"],
    });
    const env = await startTestHostDaemon({ codingPlan });
    const botId = await createTestBot(env.transport);
    const assistantBefore = (await getBot(env.transport, botId)).items.filter(
      (item) => item.kind === "assistant_message",
    ).length;

    await sendBotMessage(env.transport, { botId, text: "Hello", operationId: "op-exit" });

    const card = await waitForErrorCard(env.transport, botId);
    expect(card.payload).toMatchObject({
      cause: "model",
      title: "Codex stopped before answering",
      failureCode: "process_exit",
      agentLabel: "codex",
      outputTail: ["error: stream disconnected", "error: Codex exited (code 1)"],
    });
    expect(card.payload.summary).toContain("exited with code 1");
    const detail = await getBot(env.transport, botId);
    expect(detail.activeTurn).toBeNull();
    expect(detail.items.filter((item) => item.kind === "assistant_message")).toHaveLength(
      assistantBefore,
    );

    await expect.poll(() => readTurnLog(env.stateDirectory).length).toBe(1);
    expect(readTurnLog(env.stateDirectory)[0]).toMatchObject({
      botId,
      status: "failed",
      failureCode: "process_exit",
      modelSource: "coding_plan:codex",
      exitCode: 1,
      stderrTail: ["error: stream disconnected", "error: Codex exited (code 1)"],
    });
  });

  test("a coding plan that never sends a first event is stopped and the turn ends with an Error card", async () => {
    const codingPlan = createScriptedCodingPlan();
    codingPlan.queue({ kind: "silent" });
    const env = await startTestHostDaemon({
      codingPlan,
      deadlines: { firstEventMs: 300, idleMs: 5_000 },
    });
    const botId = await createTestBot(env.transport);

    await sendBotMessage(env.transport, { botId, text: "Hello", operationId: "op-first" });

    const card = await waitForErrorCard(env.transport, botId);
    expect(card.payload).toMatchObject({ cause: "model", failureCode: "first_event_timeout" });
    expect(codingPlan.terminated).toHaveLength(1);
    expect((await getBot(env.transport, botId)).activeTurn).toBeNull();
  });

  test("a coding plan that goes quiet mid-answer is stopped and the turn ends with an Error card", async () => {
    const codingPlan = createScriptedCodingPlan();
    codingPlan.queue({ kind: "stall_after_text", text: "Thinking" });
    const env = await startTestHostDaemon({
      codingPlan,
      deadlines: { firstEventMs: 5_000, idleMs: 300 },
    });
    const botId = await createTestBot(env.transport);

    await sendBotMessage(env.transport, { botId, text: "Hello", operationId: "op-idle" });

    const card = await waitForErrorCard(env.transport, botId);
    expect(card.payload).toMatchObject({ cause: "model", failureCode: "idle_timeout" });
    expect(codingPlan.terminated).toHaveLength(1);
    const detail = await getBot(env.transport, botId);
    expect(detail.activeTurn).toBeNull();
    expect(
      detail.items.some(
        (item) => item.kind === "assistant_message" && botReplyText(item.parts) === "Thinking",
      ),
    ).toBe(false);
  });

  test("Retry on a failed turn sends the same user message again and the answer lands", async () => {
    const codingPlan = createScriptedCodingPlan();
    codingPlan.queue(
      { kind: "exit", exitCode: 2, stderrTail: ["boom"] },
      { kind: "reply", text: "Second try worked." },
    );
    const env = await startTestHostDaemon({ codingPlan });
    const botId = await createTestBot(env.transport);
    await sendBotMessage(env.transport, { botId, text: "Ship it", operationId: "op-retry" });
    const card = await waitForErrorCard(env.transport, botId);

    const answered = await answerDecisionCard(env.transport, {
      botId,
      cardId: card.id,
      expectedVersion: card.version,
      answer: { decision: "retry" },
    });
    expect(answered.ok).toBe(true);

    await expect
      .poll(async () =>
        (await getBot(env.transport, botId)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Second try worked.",
        ),
      )
      .toBe(true);
    const lastRequest = codingPlan.requests.at(-1);
    expect(lastRequest?.messages.at(-1)).toMatchObject({ role: "user", text: "Ship it" });
    const detail = await getBot(env.transport, botId);
    expect(detail.items.filter((item) => item.kind === "user_message")).toHaveLength(1);
    expect(detail.decisionCards.find((c) => c.id === card.id)?.status).toBe("answered");
  });

  test("Retry while the Bot model is not Ready is refused like a send: no new turn, the card stays open", async () => {
    const codingPlan = createScriptedCodingPlan();
    codingPlan.queue({ kind: "exit", exitCode: 1, stderrTail: ["boom"] });
    let shell = fakeLoginShell({ codex: {} });
    const env = await startTestHostDaemon({
      codingPlan,
      loginShell: { run: (command) => shell.run(command) },
    });
    const botId = await createTestBot(env.transport);
    await sendBotMessage(env.transport, { botId, text: "Ship it", operationId: "op-not-ready" });
    const card = await waitForErrorCard(env.transport, botId);
    await expect.poll(() => readTurnLog(env.stateDirectory).length).toBe(1);

    // The owner signs out of the coding plan outside Sigo, and discovery notices, before Retry.
    shell = fakeLoginShell({ codex: { status: "sign_in_required" } });
    await detectCliAgents(env.transport);
    expect((await getBot(env.transport, botId)).modelReadiness?.state).toBe("sign_in_required");
    const refused = await env.post(BOT_API_PATHS.answerDecision, {
      botId,
      cardId: card.id,
      expectedVersion: card.version,
      answer: { decision: "retry" },
    });

    expect(refused.status).toBe(412);
    expect(await refused.json()).toMatchObject({
      error: "model_not_ready",
      modelReadiness: { state: "sign_in_required" },
    });
    expect(codingPlan.requests).toHaveLength(1);
    const detail = await getBot(env.transport, botId);
    expect(detail.activeTurn).toBeNull();
    expect(detail.decisionCards.find((c) => c.id === card.id)?.status).toBe("pending");
    expect(readTurnLog(env.stateDirectory)).toHaveLength(1);
  });

  test.each([
    { label: "with a partial reply", partial: "  **Draft** \u{1f331}\n\n" },
    { label: "before producing a partial reply", partial: "" },
  ])("recovers a turn interrupted by restart $label without rerunning it", async ({ partial }) => {
    const codingPlan = createScriptedCodingPlan();
    codingPlan.queue(partial ? { kind: "stall_after_text", text: partial } : { kind: "silent" });
    const first = await startTestHostDaemon({
      codingPlan,
      deadlines: { firstEventMs: 60_000, idleMs: 60_000 },
    });
    const botId = await createTestBot(first.transport);
    const { turnId } = await sendBotMessage(first.transport, {
      botId,
      text: "Long job",
      operationId: "op-restart",
    });
    await expect.poll(() => codingPlan.requests.length).toBe(1);
    const expected = partial ? [partial] : [];
    await expect
      .poll(async () => {
        const detail = await getBot(first.transport, botId);
        return detail.activeTurn?.parts.flatMap((part) =>
          part.kind === "text" ? [part.text] : [],
        );
      })
      .toEqual(expected);
    const queued = await sendBotMessage(first.transport, {
      botId,
      text: "One more detail",
      operationId: "op-restart-steer",
    });
    expect(queued.steered).toBe(true);
    await first.stop();

    const restartedPlan = createScriptedCodingPlan();
    const second = await startTestHostDaemon({ codingPlan: restartedPlan });
    const card = await waitForErrorCard(second.transport, botId);
    expect(card.payload).toMatchObject({
      cause: "interrupted",
      title: "Your message was interrupted",
      quote: "Long job",
    });

    const recovered = await getBot(second.transport, botId);
    expect(recovered.activeTurn).toBeNull();
    const replies = recovered.items.flatMap((item) =>
      item.kind === "assistant_message" && item.turnId === turnId ? [botReplyText(item.parts)] : [],
    );
    expect(replies).toEqual(expected);
    expect(recovered.items).not.toContainEqual(
      expect.objectContaining({ kind: "assistant_message", turnId: queued.turnId }),
    );
    expect(restartedPlan.requests).toHaveLength(0);

    // Nothing reruns on its own, even once the engine is busy again with a new message.
    restartedPlan.queue({ kind: "reply", text: "Fresh answer." });
    await sendBotMessage(second.transport, { botId, text: "New message", operationId: "op-new" });
    await expect
      .poll(async () =>
        (await getBot(second.transport, botId)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Fresh answer.",
        ),
      )
      .toBe(true);
    expect(restartedPlan.requests).toHaveLength(1);
    expect(restartedPlan.requests[0]?.messages.at(-1)).toMatchObject({
      role: "user",
      text: "New message",
    });
    const detail = await getBot(second.transport, botId);
    const settled = detail.decisionCards.find((c) => c.id === card.id);
    expect(settled?.status).toBe("superseded");
    expect(readTurnLog(second.stateDirectory).map((line) => line.status)).toContain("interrupted");
  });

  test("recovery links an interrupted manual Retry to the original message", async () => {
    const codingPlan = createScriptedCodingPlan();
    codingPlan.queue(
      { kind: "exit", exitCode: 1, stderrTail: ["stream disconnected"] },
      { kind: "stall_after_text", text: "Retried draft" },
    );
    const first = await startTestHostDaemon({ codingPlan });
    const botId = await createTestBot(first.transport);
    const { userItem } = await sendBotMessage(first.transport, {
      botId,
      text: "Draft a plan",
      operationId: "op-manual-retry",
    });
    const failed = await waitForErrorCard(first.transport, botId);
    await answerDecisionCard(first.transport, {
      botId,
      cardId: failed.id,
      expectedVersion: failed.version,
      answer: { decision: "retry" },
    });
    await expect
      .poll(async () => (await getBot(first.transport, botId)).activeTurn?.parts)
      .toContainEqual({ id: "reply", kind: "text", text: "Retried draft" });
    await first.stop();

    const restarted = createScriptedCodingPlan();
    const second = await startTestHostDaemon({ codingPlan: restarted });
    const snapshot = await getBot(second.transport, botId);
    expect(snapshot.decisionCards).toContainEqual(
      expect.objectContaining({
        kind: "error",
        status: "pending",
        payload: expect.objectContaining({
          cause: "interrupted",
          quote: "Draft a plan",
          retryItemId: userItem.id,
        }),
      }),
    );
    expect(restarted.requests).toHaveLength(0);
  });

  test("a Routine turn whose model fails opens an Error card without Retry", async () => {
    const codingPlan = createScriptedCodingPlan();
    const env = await startTestHostDaemon({ codingPlan });
    const botId = await createTestBot(env.transport);
    const routineId = await createTestRoutine(env.transport, botId);
    codingPlan.queue({ kind: "exit", exitCode: 3, stderrTail: ["routine boom"] });

    const run = await runRoutineNow(env.transport, { routineId });

    expect(run.executed).toBe(false);
    const card = await waitForErrorCard(env.transport, botId);
    expect(card.payload).toMatchObject({
      cause: "model",
      title: "Codex stopped before answering",
      failureCode: "process_exit",
      outputTail: ["routine boom"],
    });
    expect(card.payload.retryItemId).toBeUndefined();
    await expect.poll(() => readTurnLog(env.stateDirectory).length).toBe(1);
    expect(readTurnLog(env.stateDirectory)[0]).toMatchObject({ kind: "system", status: "failed" });
  });

  test("a Routine turn cut off by a Host daemon restart opens an Error card without Retry", async () => {
    const codingPlan = createScriptedCodingPlan();
    const first = await startTestHostDaemon({ codingPlan });
    const botId = await createTestBot(first.transport);
    const routineId = await createTestRoutine(first.transport, botId);
    codingPlan.queue({ kind: "reply", text: "Nothing urgent." });
    const run = await runRoutineNow(first.transport, { routineId });
    await first.stop();
    // Simulate Host daemon being killed while the Routine turn ran: its row is still running.
    const sqlite = openNodeSqliteStore(join(first.stateDirectory, "bots.sqlite"));
    try {
      sqlite.run(
        "UPDATE bot_turns SET status = 'running', finished_at = NULL WHERE id = ?",
        run.turnId ?? "",
      );
    } finally {
      sqlite.close();
    }

    const second = await startTestHostDaemon({ codingPlan: createScriptedCodingPlan() });
    const card = await waitForErrorCard(second.transport, botId);
    expect(card.payload).toMatchObject({ cause: "interrupted", failureCode: "interrupted" });
    expect(card.payload.retryItemId).toBeUndefined();
    expect(card.payload.title).toBe("A Routine was interrupted");
  });

  test("the turn log records the model each turn used: a Routine on its own Routine model logs that model", async () => {
    const codingPlan = createScriptedCodingPlan();
    const env = await startTestHostDaemon({
      codingPlan,
      loginShell: fakeLoginShell({ "claude-code": {}, codex: {} }),
    });
    const botId = await createTestBot(env.transport);
    await updateModelSlots(env.transport, {
      botId,
      brain: codingPlanTarget("claude-code"),
      routineCheap: codingPlanTarget("codex"),
    });
    const routineId = await createTestRoutine(env.transport, botId);
    codingPlan.queue({ kind: "reply", text: "Nothing urgent." });
    await runRoutineNow(env.transport, { routineId });
    // The owner switches the Bot model afterwards; the logged turn keeps what it used.
    await updateModelSlots(env.transport, { botId, brain: codingPlanTarget("codex") });

    await expect.poll(() => readTurnLog(env.stateDirectory).length).toBe(1);
    expect(readTurnLog(env.stateDirectory)[0]).toMatchObject({
      kind: "system",
      modelSlot: "routineCheap",
      modelSource: "coding_plan:codex",
      status: "done",
    });

    codingPlan.queue({ kind: "reply", text: "Hi." });
    await updateModelSlots(env.transport, { botId, brain: codingPlanTarget("claude-code") });
    await sendBotMessage(env.transport, { botId, text: "Hello", operationId: "op-log" });
    await expect.poll(() => readTurnLog(env.stateDirectory).length).toBe(2);
    expect(readTurnLog(env.stateDirectory)[1]).toMatchObject({
      kind: "user",
      modelSlot: "brain",
      modelSource: "coding_plan:claude-code",
    });
  });

  test("a custom endpoint that never sends a first event is stopped and the turn ends with an Error card", async () => {
    const endpoint = hangingEndpoint("silent");
    const env = await startTestHostDaemon({
      codingPlan: createScriptedCodingPlan(),
      fetchFn: endpoint.fetchFn,
      deadlines: { firstEventMs: 300, idleMs: 5_000 },
    });
    const botId = await createTestBot(env.transport);
    await selectCustomEndpoint(env.transport, botId);

    await sendBotMessage(env.transport, { botId, text: "Hello", operationId: "op-http-first" });

    const card = await waitForErrorCard(env.transport, botId);
    expect(card.payload).toMatchObject({ cause: "model", failureCode: "first_event_timeout" });
    expect(endpoint.aborted).toEqual(["silent"]);
    expect((await getBot(env.transport, botId)).activeTurn).toBeNull();
  });

  test("an API key turn that goes quiet mid-answer is stopped and the turn ends with an Error card", async () => {
    const endpoint = hangingEndpoint("stall_after_text");
    const env = await startTestHostDaemon({
      codingPlan: createScriptedCodingPlan(),
      fetchFn: endpoint.fetchFn,
      deadlines: { firstEventMs: 5_000, idleMs: 300 },
    });
    const botId = await createTestBot(env.transport);
    await selectCustomEndpoint(env.transport, botId);

    await sendBotMessage(env.transport, { botId, text: "Hello", operationId: "op-http-idle" });

    const card = await waitForErrorCard(env.transport, botId);
    expect(card.payload).toMatchObject({ cause: "model", failureCode: "idle_timeout" });
    expect(endpoint.aborted).toEqual(["stall_after_text"]);
    const detail = await getBot(env.transport, botId);
    expect(detail.activeTurn).toBeNull();
    expect(
      detail.items.some(
        (item) => item.kind === "assistant_message" && botReplyText(item.parts) === "Thinking",
      ),
    ).toBe(false);
  });
});
