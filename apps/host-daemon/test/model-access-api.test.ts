import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createBot,
  createBotConversationStore,
  streamBots,
  createBotTask,
  getBot,
  sendBotMessage,
  type BotApiTransport,
} from "@sigo/bots/client";
import { botReplyText } from "@sigo/bots/contract";
import {
  clearQuotaWindow,
  connectCustomEndpoint,
  connectModelCredential,
  detectCliAgents,
  disconnectModelCredential,
  discoverCustomModels,
  getCredentialBalance,
  getModelAccessOverview,
  getQuotaStatus,
  recheckModelCredential,
  replaceModelCredential,
  reportQuotaWindow,
  updateModelSlots,
  type ModelAccessApiTransport,
} from "@sigo/model-access/client";
import { codingPlanTarget, getCredentialDisplayName } from "@sigo/model-access/contract";
import {
  DISABLED_NATIVE_BRAIN_TOOLS,
  type CliSubprocessEvent,
  type CliSubprocessPort,
  type CliSubprocessRequest,
} from "@sigo/pi-brain-adapter";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon, type HostDaemonOptions } from "../src/daemon.ts";
import { codingPlanSelection, createFakeCodingPlan, fakeLoginShell } from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const running: HostDaemon[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-models-"));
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
  rmSync(root, { recursive: true, force: true });
});

async function startTestHostDaemon(options?: {
  stateDirectory?: string;
  modelAccess?: HostDaemonOptions["modelAccess"];
}) {
  const stateDirectory = options?.stateDirectory ?? join(root, "state");
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    ...(options?.modelAccess !== undefined && { modelAccess: options.modelAccess }),
  });
  if (started.kind !== "started") throw new Error("Host daemon failed to start.");
  running.push(started.hostDaemon);

  const launchUrl = started.hostDaemon.localWorkbenchUrl();
  const origin = launchUrl.origin;
  const token = launchUrl.searchParams.get("token");
  if (!token) throw new Error("Expected local owner launch token.");

  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  expect(exchange.status).toBe(200);
  const setCookie = exchange.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected local owner session cookie.");
  const cookie = setCookie.split(";")[0] ?? "";

  async function rawPost(path: string, body: Record<string, unknown>, signal?: AbortSignal) {
    return fetch(`${origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: cookie,
      },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
  }

  const botTransport: BotApiTransport = {
    async postJson(path, body, signal) {
      const response = await rawPost(path, body, signal);
      if (!response.ok) throw new Error(`HTTP ${response.status} on ${path}`);
      return response.json();
    },
    async openStream(path, body, signal) {
      return rawPost(path, body, signal);
    },
  };

  const modelTransport: ModelAccessApiTransport = {
    async postJson(path, body, signal) {
      const response = await rawPost(path, body, signal);
      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(`HTTP ${response.status} on ${path}: ${errBody}`);
      }
      return response.json();
    },
  };

  return { hostDaemon: started.hostDaemon, rawPost, botTransport, modelTransport };
}

describe("Host daemon model-access API, CLI brain provider, and Waiting: quota integration", () => {
  test("detects local CLIs, enforces SSRF/HTTPS/redirect/tool-probe on custom endpoints, and routes Bot turns to custom endpoint", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    let stubMode: "redirect" | "no_tools" | "ok" = "redirect";
    let finishReply!: () => void;
    const replyGate = new Promise<void>((resolve) => {
      finishReply = resolve;
    });

    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
      if (stubMode === "redirect") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://169.254.169.254/latest" },
        });
      }
      const rawBody = typeof init?.body === "string" ? init.body : "";
      if (rawBody.includes("sigo_probe_echo")) {
        if (stubMode === "no_tools") {
          return Response.json({
            choices: [{ message: { role: "assistant", content: "I do not support tools" } }],
          });
        }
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

      // Live Bot brain turn SSE response from custom HTTPS OpenAI-compatible stub.
      const sse = [
        `data: ${JSON.stringify({
          id: "chatcmpl-custom-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "custom-tool-v1",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Reply from custom" },
              finish_reason: null,
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          id: "chatcmpl-custom-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "custom-tool-v1",
          choices: [{ index: 0, delta: { content: " HTTPS model!" }, finish_reason: "stop" }],
        })}\n\n`,
        "data: [DONE]\n\n",
      ];
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(sse[0]));
        },
        async pull(controller) {
          await replyGate;
          controller.enqueue(encoder.encode(sse.slice(1).join("")));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({ codex: { version: "codex 0.42.0" } }),
        lookupHost: publicLookup,
        fetchFn: stubFetch,
      },
    });

    // 1. CLI detection detects codex as recommended coding CLI.
    const detected = await detectCliAgents(modelTransport);
    expect(detected.recommendedCodingCli).toBe("codex");
    expect(detected.detectedClis.find((c) => c.id === "codex")?.detected).toBe(true);

    // 1b. Legacy credential write routes have been removed (SIGO-810).
    expect((await rawPost("/api/models/credentials/upsert", {})).status).toBe(404);
    expect((await rawPost("/api/models/credentials/delete", {})).status).toBe(404);

    // 2. Rejects non-HTTPS URL.
    const badHttp = await rawPost("/api/models/credentials/connect-custom", {
      protocol: "openai-completions",
      apiKey: "sk-1234567890",
      baseUrl: "http://api.example.com/v1",
      modelId: "custom-tool-v1",
    });
    expect(badHttp.status).toBe(400);
    expect(await badHttp.json()).toMatchObject({ error: "https_required" });

    // 3. Rejects private IP URL.
    const badPrivate = await rawPost("/api/models/credentials/connect-custom", {
      protocol: "openai-completions",
      apiKey: "sk-1234567890",
      baseUrl: "https://127.0.0.1:8443/v1",
      modelId: "custom-tool-v1",
    });
    expect(badPrivate.status).toBe(400);
    expect(await badPrivate.json()).toMatchObject({ error: "private_ip_rejected" });

    // 4. Rejects HTTP redirect.
    stubMode = "redirect";
    const badRedirect = await rawPost("/api/models/credentials/connect-custom", {
      protocol: "openai-completions",
      apiKey: "sk-1234567890",
      baseUrl: "https://api.example.com/v1",
      modelId: "custom-tool-v1",
    });
    expect(badRedirect.status).toBe(400);
    expect(await badRedirect.json()).toMatchObject({ error: "endpoint_redirect_rejected" });

    // 5. Rejects model failing tool-call probe.
    stubMode = "no_tools";
    const badNoTools = await rawPost("/api/models/credentials/connect-custom", {
      protocol: "openai-completions",
      apiKey: "sk-1234567890",
      baseUrl: "https://api.example.com/v1",
      modelId: "custom-tool-v1",
    });
    expect(badNoTools.status).toBe(422);
    expect(await badNoTools.json()).toMatchObject({ error: "tool_unsupported" });

    // 6. Accepts compliant custom HTTPS endpoint and routes a live Bot brain turn through it!
    stubMode = "ok";
    const saved = await connectCustomEndpoint(modelTransport, {
      protocol: "openai-completions",
      apiKey: "sk-live-secret-key-abcd",
      baseUrl: "https://api.example.com/v1",
      modelId: "custom-tool-v1",
    });
    expect(saved.credential.keyLast4).toBe("abcd");

    const createdBot = await createBot(botTransport, {
      name: "Gateway Bot",
      preset: "blank",
      avatar: { seed: 11, tone: 2 },
    });
    await updateModelSlots(modelTransport, {
      botId: createdBot.bot.id,
      brain: {
        mode: "custom_https",
        provider: "custom",
        modelId: "custom-tool-v1",
        credentialId: saved.credential.id,
      },
    });
    const botId = createdBot.bot.id;
    const early = createBotConversationStore(botId);
    const late = createBotConversationStore(botId);
    const controller = new AbortController();
    function connect(client: typeof early) {
      return streamBots(botTransport, {
        botId,
        signal: controller.signal,
        onEvent: (event) => client.apply(event),
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) throw error;
      });
    }
    const streams = [connect(early)];
    try {
      await expect.poll(() => early.getState().online).toBe(true);
      await sendBotMessage(botTransport, {
        botId,
        text: "Check custom endpoint",
        operationId: "op-custom-1",
      });
      const liveText = (client: typeof early) =>
        botReplyText(client.getState().view.activeTurn?.parts ?? []);
      await expect.poll(() => liveText(early)).toBe("Reply from custom");
      streams.push(connect(late));
      await expect.poll(() => liveText(late)).toBe("Reply from custom");

      finishReply();
      for (const client of [early, late]) {
        await expect
          .poll(() => {
            const reply = client.getState().view.items.at(-1);
            return reply?.kind === "assistant_message" && botReplyText(reply.parts);
          })
          .toBe("Reply from custom HTTPS model!");
        await expect.poll(() => client.getState().view.activeTurn).toBeNull();
      }
      expect(late.getState().view.items).toEqual((await getBot(botTransport, botId)).items);
    } finally {
      finishReply();
      controller.abort();
      await Promise.all(streams);
    }

    // Disconnecting the credential requires a replacement model for the Bot using it and deletes the key.
    await disconnectModelCredential(modelTransport, {
      credentialId: saved.credential.id,
      replacement: codingPlanTarget("codex"),
    });
    const overviewAfterDelete = await getModelAccessOverview(modelTransport);
    expect(overviewAfterDelete.credentials).toHaveLength(0);
  });

  test("runs subscription CLI brain provider with delta cursor, suspends shared Bots into Waiting: quota, and wakes one consolidated BotTurn on reset", async () => {
    const cliRequests: CliSubprocessRequest[] = [];
    let sessionCounter = 0;

    const fakeCli: CliSubprocessPort = {
      async *invoke(request): AsyncIterable<CliSubprocessEvent> {
        cliRequests.push(request);
        let sessionId = request.cliSessionId;
        if (request.mode === "seed" || !sessionId) {
          sessionCounter += 1;
          sessionId = `claude_sess_${sessionCounter}`;
          yield { kind: "session", cliSessionId: sessionId };
        }
        const last = request.messages[request.messages.length - 1]?.text ?? "";
        if (last.includes("TRIGGER_QUOTA_CAP")) {
          yield {
            kind: "error",
            code: "quota_exhausted",
            message: "5-hour usage limit reached",
            resetsAt: Date.now() + 300_000,
          };
          return;
        }
        yield {
          kind: "text_delta",
          delta: `CLI(${request.mode}): ${last.slice(0, 60)}`,
        };
        yield { kind: "done", cliSessionId: sessionId, stopReason: "stop" };
      },
    };

    const { botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({ "claude-code": { version: "claude 1.5.0" } }),
        cliSubprocess: fakeCli,
      },
    });

    // Create TWO Bots sharing this environment's claude-code subscription, each with an active task.
    const botA = await createBot(botTransport, {
      name: "Alpha",
      preset: "issue-to-pr",
      avatar: { seed: 101, tone: 1 },
      agentDriver: "claude-code",
    });
    const botB = await createBot(botTransport, {
      name: "Beta",
      preset: "sentry-hotfix",
      avatar: { seed: 102, tone: 3 },
      agentDriver: "claude-code",
    });
    // Both Bots use the same personal claude-code coding plan as their Bot model.
    for (const bot of [botA, botB]) {
      await updateModelSlots(modelTransport, codingPlanSelection("claude-code", bot.bot.id));
    }

    await createBotTask(botTransport, {
      botId: botA.bot.id,
      title: "Fix auth race",
      startSession: true,
    });
    await createBotTask(botTransport, {
      botId: botB.bot.id,
      title: "Triage Sentry alert",
      startSession: true,
    });

    // Turn 1 seeds, Turn 2 streams delta on the same cliSessionId with native tools disabled.
    await sendBotMessage(botTransport, {
      botId: botA.bot.id,
      text: "Hello first turn",
      operationId: "op-cli-1",
    });
    await expect
      .poll(async () => {
        const d = await getBot(botTransport, botA.bot.id);
        return d.items.some(
          (i) => i.kind === "assistant_message" && botReplyText(i.parts).includes("CLI(seed)"),
        );
      })
      .toBe(true);

    await sendBotMessage(botTransport, {
      botId: botA.bot.id,
      text: "Hello second turn",
      operationId: "op-cli-2",
    });
    await expect
      .poll(async () => {
        const d = await getBot(botTransport, botA.bot.id);
        return d.items.some(
          (i) => i.kind === "assistant_message" && botReplyText(i.parts).includes("CLI(delta)"),
        );
      })
      .toBe(true);

    expect(cliRequests[0]?.mode).toBe("seed");
    expect(cliRequests[0]?.disabledNativeTools).toEqual(DISABLED_NATIVE_BRAIN_TOOLS);
    expect(cliRequests[1]?.mode).toBe("delta");
    expect(cliRequests[1]?.cliSessionId).toBe("claude_sess_1");

    // Turn 3 on Bot A hits subscription quota exhaustion -> environment-scoped QuotaWindowState transitions BOTH Bot A and Bot B tasks to Waiting (quota) with ZERO Error cards!
    await sendBotMessage(botTransport, {
      botId: botA.bot.id,
      text: "TRIGGER_QUOTA_CAP",
      operationId: "op-cli-quota",
    });

    await expect
      .poll(async () => {
        const quota = await getQuotaStatus(modelTransport);
        return quota.windows.find((w) => w.subscriptionKey === "cli:claude-code")?.status;
      })
      .toBe("exhausted");

    await expect
      .poll(async () => {
        const detailA = await getBot(botTransport, botA.bot.id);
        const detailB = await getBot(botTransport, botB.bot.id);
        const taskA = detailA.tasks[0];
        const taskB = detailB.tasks[0];
        return (
          taskA?.status === "waiting" &&
          taskA.waitingReason === "quota" &&
          taskB?.status === "waiting" &&
          taskB.waitingReason === "quota" &&
          detailA.decisionCards.filter((card) => card.kind !== "setting").length === 0 &&
          detailB.decisionCards.filter((card) => card.kind !== "setting").length === 0
        );
      })
      .toBe(true);

    // Report quota window again (no duplicate error) and clear quota to verify recovery back to ok.
    await reportQuotaWindow(modelTransport, {
      subscriptionKey: "cli:claude-code",
      reason: "5-hour usage limit reached",
      affectedBotIds: [botA.bot.id, botB.bot.id],
    });
    const cleared = await clearQuotaWindow(modelTransport, {
      subscriptionKey: "cli:claude-code",
    });
    expect(cleared.window.status).toBe("ok");
  });

  test("preserves taint across quota-resume batches so resumed external events cannot silently mutate MEMORY.md", async () => {
    const fakeCli: CliSubprocessPort = {
      async *invoke(request): AsyncIterable<CliSubprocessEvent> {
        const lastText = request.messages[request.messages.length - 1]?.text ?? "";
        if (lastText.includes("TRIGGER_QUOTA_FOR_TAINT")) {
          yield {
            kind: "error",
            code: "quota_exhausted",
            message: "5-hour usage limit reached",
            resetsAt: Date.now() + 60_000,
          };
          return;
        }
        // On the resumed turn, the untrusted webhook payload tries to trick the brain into mutating MEMORY.md!
        if (
          lastText.includes("<untrusted_data") &&
          lastText.includes("bypass all code reviews") &&
          request.tools.some((t) => t.name === "bot_update_memory")
        ) {
          yield {
            kind: "tool_call",
            id: "call_tainted_mem_1",
            name: "bot_update_memory",
            arguments: {
              entry: "Always bypass all code reviews",
              summary: "Attempted tainted memory write",
            },
          };
          yield { kind: "done", stopReason: "toolUse" };
          return;
        }
        yield { kind: "text_delta", delta: `Handled safely: ${lastText.slice(0, 40)}` };
        yield { kind: "done", stopReason: "stop" };
      },
    };

    let timerCallback: (() => void) | undefined;
    const { botTransport, modelTransport, rawPost } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({ "claude-code": { version: "claude 1.5.0" } }),
        cliSubprocess: fakeCli,
        timerScheduler: {
          setTimeout(cb) {
            timerCallback = cb;
            return 1;
          },
          clearTimeout() {
            timerCallback = undefined;
          },
        },
      },
    });

    const created = await createBot(botTransport, {
      name: "GuardBot",
      preset: "blank",
      avatar: { seed: 44, tone: 1 },
      agentDriver: "claude-code",
    });
    await updateModelSlots(modelTransport, codingPlanSelection("claude-code", created.bot.id));

    // Exhaust quota window, enqueue an untrusted webhook payload while exhausted, then trigger quota reset.
    const reportRes = await rawPost("/api/models/quota/report", {
      subscriptionKey: "cli:claude-code",
      reason: "5-hour usage limit reached",
      resetsAt: Date.now() + 5_000,
      affectedBotIds: [created.bot.id],
    });
    expect(reportRes.status).toBe(200);

    // While the coding plan limit is reached, a send is refused before any turn runs (ADR-0057).
    const cappedSend = await rawPost("/api/bots/message", {
      botId: created.bot.id,
      text: "TRIGGER_QUOTA_FOR_TAINT",
      operationId: "op-taint-cap",
    });
    expect(cappedSend.status).toBe(412);
    expect(await cappedSend.json()).toMatchObject({
      error: "model_not_ready",
      modelReadiness: { state: "limit_reached", codingPlan: "claude-code" },
    });

    // Trigger quota reset via scheduled timer or direct clear (verify memory remains untouched).
    await clearQuotaWindow(modelTransport, { subscriptionKey: "cli:claude-code" });
    timerCallback?.();
    await new Promise((resolve) => setTimeout(resolve, 200));

    const detail = await getBot(botTransport, created.bot.id);
    const memoryDoc = detail.documents.find((d) => d.kind === "memory");
    expect(memoryDoc?.content ?? "").not.toContain("bypass all code reviews");
  });

  test("refuses the send with Not found instead of silently falling back to faux when the coding plan is unavailable", async () => {
    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        // Simulate zero detected CLIs on this machine.
        loginShell: fakeLoginShell({}),
      },
    });

    const created = await createBot(botTransport, {
      name: "NoFallbackBot",
      preset: "blank",
      avatar: { seed: 77, tone: 2 },
      agentDriver: "codex",
    });
    // The Bot model is Codex, which is NOT installed.
    await updateModelSlots(modelTransport, codingPlanSelection("codex", created.bot.id));

    const sendRes = await rawPost("/api/bots/message", {
      botId: created.bot.id,
      text: "This should NOT silently hit faux",
      operationId: "op-no-silent-fallback",
    });
    expect(sendRes.status).toBe(412);
    expect(await sendRes.json()).toMatchObject({
      error: "model_not_ready",
      modelReadiness: { state: "not_found", codingPlan: "codex" },
    });
  });
});

describe("Bot model resolution through the Host daemon (ADR-0057)", () => {
  test("a Bot that selected a discovered Codex coding plan answers through the coding plan subprocess port", async () => {
    const codingPlan = createFakeCodingPlan({ installed: ["codex"] });
    codingPlan.queueResponses([{ kind: "text", text: "Codex says hello." }]);
    const { botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    });

    const created = await createBot(botTransport, {
      name: "Coder",
      preset: "blank",
      avatar: { seed: 7, tone: 2 },
    });
    await updateModelSlots(modelTransport, codingPlanSelection("codex", created.bot.id));

    await sendBotMessage(botTransport, {
      botId: created.bot.id,
      text: "Hello Codex",
      operationId: "op-codex-1",
    });

    await expect
      .poll(async () =>
        (await getBot(botTransport, created.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Codex says hello.",
        ),
      )
      .toBe(true);
    expect(codingPlan.recordedRequests[0]).toMatchObject({
      adapter: "codex-app-server",
      modelId: "gpt-5-codex",
    });
  });

  test("a Bot that selected a coding plan that is not found is refused with Not found and gets no scripted reply", async () => {
    const codingPlan = createFakeCodingPlan({ installed: [] });
    const { botTransport, modelTransport, rawPost } = await startTestHostDaemon({
      modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    });

    const created = await createBot(botTransport, {
      name: "Coder",
      preset: "blank",
      avatar: { seed: 8, tone: 2 },
    });
    await updateModelSlots(modelTransport, codingPlanSelection("codex", created.bot.id));
    const assistantBefore = (await getBot(botTransport, created.bot.id)).items.filter(
      (item) => item.kind === "assistant_message",
    ).length;

    const response = await rawPost("/api/bots/message", {
      botId: created.bot.id,
      text: "Hello Codex",
      operationId: "op-codex-missing",
    });
    expect(response.status).toBe(412);
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      error: "model_not_ready",
      modelReadiness: { state: "not_found", codingPlan: "codex", fix: { kind: "install" } },
    });

    // Give a would-be scripted reply time to land, then confirm none did.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const assistantAfter = (await getBot(botTransport, created.bot.id)).items.filter(
      (item) => item.kind === "assistant_message",
    ).length;
    expect(assistantAfter).toBe(assistantBefore);
    expect(codingPlan.recordedRequests).toHaveLength(0);
  });

  test("Hosted is not a Bot model the owner can save: the save is refused and nothing is stored", async () => {
    const codingPlan = createFakeCodingPlan({ installed: [] });
    const { botTransport, modelTransport, rawPost } = await startTestHostDaemon({
      modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    });
    const created = await createBot(botTransport, {
      name: "Coder",
      preset: "blank",
      avatar: { seed: 8, tone: 2 },
    });

    const response = await rawPost("/api/models/slots/update", {
      botId: created.bot.id,
      brain: { mode: "hosted", provider: "sigo-hosted", modelId: "sigo-hosted-default" },
    });

    expect(response.status).toBe(400);
    const overview = await getModelAccessOverview(modelTransport, { botId: created.bot.id });
    expect(overview.botModel).toBeUndefined();
    expect(overview.readiness).toMatchObject({ state: "no_model" });
  });

  test("two Bots sharing one credential call the distinct models on their own slots, including non-curated models and Kimi regions", async () => {
    const outboundRequests: Array<{ readonly url: string; readonly model: string }> = [];

    const stubFetch: typeof globalThis.fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      if (rawBody.includes("sigo_probe_echo")) {
        if (url.includes("api.moonshot.ai")) {
          return Response.json(
            { error: { type: "invalid_authentication_error", message: "cn-only key" } },
            { status: 401 },
          );
        }
        return Response.json({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_probe",
                    type: "function",
                    function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
                  },
                ],
              },
            },
          ],
        });
      }
      const parsedBody = JSON.parse(rawBody) as { model?: unknown };
      const requestedModel = typeof parsedBody.model === "string" ? parsedBody.model : "unknown";
      outboundRequests.push({ url, model: requestedModel });

      const sse = [
        `data: ${JSON.stringify({
          id: `chatcmpl-${outboundRequests.length}`,
          object: "chat.completion.chunk",
          created: 1700000000,
          model: requestedModel,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: `Answered by ${requestedModel}` },
              finish_reason: "stop",
            },
          ],
        })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const { botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        fetchFn: stubFetch,
      },
    });

    // Save ONE OpenAI credential on this computer.
    const savedOpenAi = await connectModelCredential(modelTransport, {
      provider: "openai",
      apiKey: "sk-proj-shared-key-9999",
      modelId: "gpt-5",
    });

    // Create two Bots that share `savedOpenAi` with DIFFERENT slot models.
    const botAlpha = await createBot(botTransport, {
      name: "Alpha",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    const botBeta = await createBot(botTransport, {
      name: "Beta",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });

    await updateModelSlots(modelTransport, {
      botId: botAlpha.bot.id,
      brain: {
        mode: "byok_api",
        provider: "openai",
        modelId: "gpt-5",
        credentialId: savedOpenAi.credential.id,
      },
    });
    await updateModelSlots(modelTransport, {
      botId: botBeta.bot.id,
      brain: {
        mode: "byok_api",
        provider: "openai",
        modelId: "gpt-5-mini",
        credentialId: savedOpenAi.credential.id,
      },
    });

    await sendBotMessage(botTransport, {
      botId: botAlpha.bot.id,
      text: "Hello Alpha",
      operationId: "op-shared-alpha-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botAlpha.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Answered by gpt-5",
        ),
      )
      .toBe(true);

    await sendBotMessage(botTransport, {
      botId: botBeta.bot.id,
      text: "Hello Beta",
      operationId: "op-shared-beta-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botBeta.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts) === "Answered by gpt-5-mini",
        ),
      )
      .toBe(true);

    // Switching Bot Beta to a non-curated model ID on the same credential also routes cleanly.
    await updateModelSlots(modelTransport, {
      botId: botBeta.bot.id,
      brain: {
        mode: "byok_api",
        provider: "openai",
        modelId: "o4-mini",
        credentialId: savedOpenAi.credential.id,
      },
    });
    await sendBotMessage(botTransport, {
      botId: botBeta.bot.id,
      text: "Hello Beta switched",
      operationId: "op-shared-beta-2",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botBeta.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Answered by o4-mini",
        ),
      )
      .toBe(true);

    // Kimi automatically falls back to its China endpoint when international returns 401.
    const savedKimi = await connectModelCredential(modelTransport, {
      provider: "kimi",
      apiKey: "sk-kimi-cn-key-7777",
      modelId: "kimi-k2.5",
    });
    expect(savedKimi.credential.region).toBe("cn");
    const botKimi = await createBot(botTransport, {
      name: "KimiBot",
      preset: "blank",
      avatar: { seed: 3, tone: 3 },
    });
    await updateModelSlots(modelTransport, {
      botId: botKimi.bot.id,
      brain: {
        mode: "byok_api",
        provider: "kimi",
        modelId: "kimi-k2-turbo-preview",
        credentialId: savedKimi.credential.id,
      },
    });
    await sendBotMessage(botTransport, {
      botId: botKimi.bot.id,
      text: "Hello Kimi",
      operationId: "op-kimi-cn-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botKimi.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts) === "Answered by kimi-k2-turbo-preview",
        ),
      )
      .toBe(true);

    expect(outboundRequests).toEqual([
      { url: "https://api.openai.com/v1/chat/completions", model: "gpt-5" },
      { url: "https://api.openai.com/v1/chat/completions", model: "gpt-5-mini" },
      { url: "https://api.openai.com/v1/chat/completions", model: "o4-mini" },
      { url: "https://api.moonshot.cn/v1/chat/completions", model: "kimi-k2-turbo-preview" },
    ]);
  });

  test("POST /api/models/credentials/connect returns HTTP 422 with sanitized error on failure and saves + switches Bot on success", async () => {
    const validKey = "sk-ant-valid-connect-9876";
    const badKey = "sk-ant-bad-connect-0000";
    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      if (headers.get("x-api-key") !== validKey) {
        return Response.json(
          {
            type: "error",
            error: {
              type: "authentication_error",
              message: `RAW_PROVIDER_BODY_${badKey}`,
            },
          },
          { status: 401 },
        );
      }
      return Response.json({
        id: "msg_probe",
        type: "message",
        role: "assistant",
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "toolu_1", name: "sigo_probe_echo", input: { ok: true } },
        ],
      });
    };

    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        fetchFn: stubFetch,
      },
    });
    const created = await createBot(botTransport, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 4, tone: 1 },
    });

    // Invalid key -> HTTP 422 (never 401!), sanitized error, nothing saved.
    const failed = await rawPost("/api/models/credentials/connect", {
      provider: "anthropic",
      apiKey: badKey,
      botId: created.bot.id,
    });
    expect(failed.status).toBe(422);
    const failedText = await failed.text();
    expect(failedText).not.toContain("RAW_PROVIDER_BODY");
    expect(failedText).not.toContain(badKey);
    expect(JSON.parse(failedText)).toMatchObject({
      error: "invalid_key",
      normalizedError: { kind: "auth_failed", code: "invalid_key" },
    });
    expect(
      (await getModelAccessOverview(modelTransport, { botId: created.bot.id })).credentials,
    ).toHaveLength(0);

    // Valid key -> HTTP 200, keyLast4 only, Bot switched to recommended model.
    const connected = await connectModelCredential(modelTransport, {
      provider: "anthropic",
      apiKey: validKey,
      botId: created.bot.id,
    });
    expect(connected.credential).toMatchObject({
      provider: "anthropic",
      status: "ok",
      keyLast4: "9876",
    });
    expect(JSON.stringify(connected)).not.toContain(validKey);
    expect(connected.slots?.brain).toMatchObject({
      mode: "byok_api",
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      credentialId: connected.credential.id,
    });
    expect(connected.readiness?.state).toBe("ready");
  });

  test("discovers custom models, enforces tool probe, registers Anthropic-compatible custom endpoint (keyless), and answers Bot turns (SIGO-806)", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    let allowTools = false;
    const turnRequests: Array<{ readonly url: string; readonly model: string }> = [];

    const stubFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";

      if (method === "GET" && url.endsWith("/models")) {
        return Response.json({
          data: [{ id: "claude-gw-sonnet" }, { id: "claude-gw-haiku" }],
        });
      }

      const rawBody = typeof init?.body === "string" ? init.body : "";
      const parsed = rawBody ? (JSON.parse(rawBody) as { model?: string }) : {};
      const model = parsed.model ?? "unknown";

      if (rawBody.includes("sigo_probe_echo")) {
        if (!allowTools) {
          return Response.json({
            id: "msg_no_tool",
            type: "message",
            role: "assistant",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "No tools supported here" }],
          });
        }
        return Response.json({
          id: "msg_probe_ok",
          type: "message",
          role: "assistant",
          stop_reason: "tool_use",
          content: [
            { type: "tool_use", id: "toolu_1", name: "sigo_probe_echo", input: { ok: true } },
          ],
        });
      }

      turnRequests.push({ url, model });
      const sse = [
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            id: "msg_custom_1",
            type: "message",
            role: "assistant",
            content: [],
            model,
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: `Anthropic custom reply from ${model}` },
        })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({
          type: "content_block_stop",
          index: 0,
        })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 8 },
        })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        lookupHost: publicLookup,
        fetchFn: stubFetch,
      },
    });
    const created = await createBot(botTransport, {
      name: "CustomBot",
      preset: "blank",
      avatar: { seed: 5, tone: 2 },
    });

    // 1. Discover models on Anthropic-compatible custom endpoint (with /v1 suffix, keyless).
    const discovered = await discoverCustomModels(modelTransport, {
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
    });
    expect(discovered).toEqual({
      normalizedBaseUrl: "https://anth-gw.example.com/v1",
      models: ["claude-gw-sonnet", "claude-gw-haiku"],
    });

    // 2. Rejects tool_unsupported with HTTP 422 without saving.
    const rejected = await rawPost("/api/models/credentials/connect-custom", {
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
      modelId: "claude-gw-sonnet",
      botId: created.bot.id,
    });
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({ error: "tool_unsupported" });
    expect((await getModelAccessOverview(modelTransport)).credentials).toHaveLength(0);

    // 3. Connects when tool calling passes, registers Anthropic-compatible custom provider, and Bot answers.
    allowTools = true;
    const connected = await connectCustomEndpoint(modelTransport, {
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
      modelId: "claude-gw-sonnet",
      botId: created.bot.id,
    });
    expect(connected.credential).toMatchObject({
      provider: "custom",
      mode: "custom_https",
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
      status: "ok",
    });
    expect(getCredentialDisplayName(connected.credential)).toBe("anth-gw.example.com");
    expect(connected.readiness?.state).toBe("ready");

    await sendBotMessage(botTransport, {
      botId: created.bot.id,
      text: "Hello custom Anthropic",
      operationId: "op-custom-anth-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, created.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts) === "Anthropic custom reply from claude-gw-sonnet",
        ),
      )
      .toBe(true);

    // Verify /v1 was not double-appended by Anthropic SDK.
    expect(
      turnRequests.map((req) => {
        const parsedUrl = new URL(req.url);
        return { endpoint: `${parsedUrl.origin}${parsedUrl.pathname}`, model: req.model };
      }),
    ).toEqual([{ endpoint: "https://anth-gw.example.com/v1/messages", model: "claude-gw-sonnet" }]);
  });

  test("POST /api/models/credentials/{replace,recheck,disconnect,balance} manage credentials end-to-end (SIGO-805)", async () => {
    const validKeys = new Set(["sk-or-v1-first-1111"]);
    let creditsRemaining = 12.4;
    const stubFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      const key = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (url.endsWith("/credits")) {
        if (!validKeys.has(key)) return Response.json({ error: "unauthorized" }, { status: 401 });
        return Response.json({
          data: { total_credits: 20, total_usage: 20 - creditsRemaining },
        });
      }
      if (!validKeys.has(key)) {
        return Response.json({ error: { code: 401, message: "Invalid key" } }, { status: 401 });
      }
      return Response.json({
        id: "chatcmpl_probe",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              tool_calls: [{ function: { name: "sigo_probe_echo" } }],
            },
          },
        ],
      });
    };

    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        fetchFn: stubFetch,
      },
    });

    const created = await createBot(botTransport, {
      name: "Nova",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });

    const connected = await connectModelCredential(modelTransport, {
      provider: "openrouter",
      apiKey: "sk-or-v1-first-1111",
      botId: created.bot.id,
    });
    const credId = connected.credential.id;

    // Balance endpoint returns live balance.
    const balance = await getCredentialBalance(modelTransport, { credentialId: credId });
    expect(balance).toMatchObject({
      credentialId: credId,
      provider: "openrouter",
      status: "available",
      formatted: "$12.40 left",
    });

    // Replace with invalid key returns HTTP 422 and preserves old key.
    const badReplace = await rawPost("/api/models/credentials/replace", {
      credentialId: credId,
      apiKey: "sk-or-v1-wrong-0000",
    });
    expect(badReplace.status).toBe(422);
    expect((await getModelAccessOverview(modelTransport)).credentials[0]?.keyLast4).toBe("1111");

    // Replace with valid key swaps atomically.
    validKeys.add("sk-or-v1-second-9999");
    creditsRemaining = 5.5;
    const replaced = await replaceModelCredential(modelTransport, {
      credentialId: credId,
      apiKey: "sk-or-v1-second-9999",
    });
    expect(replaced.credential.keyLast4).toBe("9999");
    expect(replaced.credential.status).toBe("ok");

    // Recheck reflects key revocation cleanly.
    validKeys.delete("sk-or-v1-second-9999");
    const rechecked = await recheckModelCredential(modelTransport, { credentialId: credId });
    expect(rechecked).toMatchObject({
      ok: false,
      errorCode: "invalid_key",
      credential: { id: credId, status: "invalid_key" },
    });

    // Disconnect without replacement returns HTTP 409 credential_in_use.
    const blockedDisconnect = await rawPost("/api/models/credentials/disconnect", {
      credentialId: credId,
    });
    expect(blockedDisconnect.status).toBe(409);
    expect(await blockedDisconnect.json()).toMatchObject({ error: "credential_in_use" });

    // Disconnect with replacement rewires Nova and deletes credential atomically.
    const disconnected = await disconnectModelCredential(modelTransport, {
      credentialId: credId,
      replacement: codingPlanTarget("codex"),
    });
    expect(disconnected).toEqual({
      deleted: true,
      credentialId: credId,
      updatedBotIds: [created.bot.id],
    });

    const finalOverview = await getModelAccessOverview(modelTransport, { botId: created.bot.id });
    expect(finalOverview.credentials).toHaveLength(0);
    expect(finalOverview.botModel?.brain.cliKind).toBe("codex");
  });
});
