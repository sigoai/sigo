import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBot, getBot, sendBotMessage, type BotApiTransport } from "@sigo/bots/client";
import { BOT_MIGRATIONS } from "@sigo/bots/server";
import {
  connectModelCredential,
  getModelAccessOverview,
  updateModelSlots,
  type ModelAccessApiTransport,
} from "@sigo/model-access/client";
import type { ListedModelProviderId } from "@sigo/model-access/contract";
import {
  MODEL_ACCESS_MIGRATIONS,
  createModelAccessService,
  type ModelAccessService,
} from "@sigo/model-access/server";
import { createRoutine, runRoutineNow, type RoutineApiTransport } from "@sigo/routines/client";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { readProviderBaseUrlOverrides } from "../src/bot-runtime.ts";
import { startHostDaemon, type HostDaemonOptions } from "../src/daemon.ts";
import {
  recoverCredentialFromTurnSuccess,
  updateCredentialStatusFromTurnFailure,
} from "../src/model-access-runtime.ts";
import { fakeLoginShell } from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const cleanups: Array<() => Promise<void> | void> = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-cred-runtime-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(join(assets, "index.html"), "<!doctype html><html><body></body></html>");
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  rmSync(root, { recursive: true, force: true });
});

function openAiProbeOk(): Response {
  return Response.json({
    id: "chatcmpl_probe",
    choices: [
      {
        index: 0,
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

function anthropicProbeOk(): Response {
  return Response.json({
    id: "msg_probe",
    type: "message",
    role: "assistant",
    stop_reason: "tool_use",
    content: [{ type: "tool_use", id: "toolu_1", name: "sigo_probe_echo", input: { ok: true } }],
  });
}

function openAiSseReply(model: string, text: string): Response {
  const sse = [
    `data: ${JSON.stringify({
      id: "chatcmpl_1",
      object: "chat.completion.chunk",
      created: 1_750_000_000,
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl_1",
      object: "chat.completion.chunk",
      created: 1_750_000_000,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(sse, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function createIsolatedService(fetchFn: typeof globalThis.fetch): ModelAccessService {
  const dir = mkdtempSync(join(root, "svc-"));
  const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
  runNamespaceMigrations(sqlite, [BOT_MIGRATIONS, MODEL_ACCESS_MIGRATIONS]);
  const service = createModelAccessService({
    sqlite,
    environmentId: "env-unit",
    stateDirectory: dir,
    loginShell: fakeLoginShell({}),
    fetchFn,
  });
  cleanups.push(() => {
    service.close();
    sqlite.close();
  });
  return service;
}

async function startTestHostDaemon(modelAccess: NonNullable<HostDaemonOptions["modelAccess"]>) {
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory: join(root, "state"),
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    modelAccess,
  });
  if (started.kind !== "started") throw new Error("Host daemon failed to start.");
  cleanups.push(() => started.hostDaemon.stop());
  const origin = started.hostDaemon.localWorkbenchUrl().origin;
  const token = started.hostDaemon.localWorkbenchUrl().searchParams.get("token") ?? "";
  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  const cookie = exchange.headers.get("set-cookie")?.split(";")[0] ?? "";
  const post = (path: string, body: unknown, signal?: AbortSignal) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
  const json = async (path: string, body: unknown, signal?: AbortSignal) => {
    const response = await post(path, body, signal);
    if (!response.ok)
      throw new Error(`HTTP ${response.status} on ${path}: ${await response.text()}`);
    return response.json();
  };
  const bots: BotApiTransport = { postJson: json, openStream: post };
  const models: ModelAccessApiTransport = { postJson: json };
  const routines: RoutineApiTransport = { postJson: json };
  return { bots, models, routines };
}

describe("runtime credential status helpers (brain & routineCheap slots)", () => {
  test("updates status for provider-specific out-of-credit errors and recovers on done", async () => {
    const service = createIsolatedService(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return url.includes("/messages") ? anthropicProbeOk() : openAiProbeOk();
    });

    const cases: readonly {
      readonly provider: ListedModelProviderId;
      readonly detail: string;
    }[] = [
      {
        provider: "openai",
        detail:
          '429 {"error":{"type":"insufficient_quota","code":"insufficient_quota","message":"You exceeded your current quota"}}',
      },
      {
        provider: "kimi",
        detail:
          '429 {"error":{"type":"exceeded_current_quota_error","message":"insufficient balance"}}',
      },
      {
        provider: "anthropic",
        detail:
          '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
      },
      {
        provider: "deepseek",
        detail: '402 {"error":{"message":"Insufficient Balance"}}',
      },
      {
        provider: "openrouter",
        detail: '402 {"error":{"code":402,"message":"This request requires more credits."}}',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const botId = `bot-${entry.provider}`;
      const connected = await service.connectCredential({
        provider: entry.provider,
        apiKey: `sk-test-${entry.provider}-${index}234`,
        botId,
      });

      // Plain 429 rate limit must NOT mark out_of_credit.
      updateCredentialStatusFromTurnFailure(service, {
        botId,
        modelSlot: "brain",
        detail: '429 {"error":{"type":"rate_limit_error","message":"Rate limit reached"}}',
      });
      expect(service.store.getCredential(connected.credential.id)?.status).toBe("ok");

      // Provider-specific billing failure marks out_of_credit.
      updateCredentialStatusFromTurnFailure(service, {
        botId,
        modelSlot: "brain",
        detail: entry.detail,
      });
      expect(service.store.getCredential(connected.credential.id)?.status).toBe("out_of_credit");

      // Failed or aborted turn does NOT recover.
      recoverCredentialFromTurnSuccess(service, {
        botId,
        modelSlot: "brain",
        status: "failed",
        finishedAt: 1_750_000_001_000,
      });
      expect(service.store.getCredential(connected.credential.id)?.status).toBe("out_of_credit");

      // Next successful turn automatically recovers status back to ok.
      recoverCredentialFromTurnSuccess(service, {
        botId,
        modelSlot: "brain",
        status: "done",
        finishedAt: 1_750_000_002_000,
      });
      expect(service.store.getCredential(connected.credential.id)?.status).toBe("ok");
      expect(service.botModelReadiness(botId).state).toBe("ready");
    }
  });

  test("updates and recovers a separate routineCheap credential without touching brain", async () => {
    const service = createIsolatedService(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return url.includes("/messages") ? anthropicProbeOk() : openAiProbeOk();
    });
    const brainCred = await service.connectCredential({
      provider: "anthropic",
      apiKey: "sk-ant-brain-1234",
      botId: "bot-split",
    });
    const routineCred = await service.connectCredential({
      provider: "deepseek",
      apiKey: "sk-deepseek-routine-5678",
    });
    service.updateSlots({
      botId: "bot-split",
      routineCheap: {
        mode: "byok_api",
        provider: "deepseek",
        modelId: "deepseek-chat",
        credentialId: routineCred.credential.id,
      },
    });

    updateCredentialStatusFromTurnFailure(service, {
      botId: "bot-split",
      modelSlot: "routineCheap",
      detail: '402 {"error":{"message":"Insufficient Balance"}}',
    });
    expect(service.store.getCredential(brainCred.credential.id)?.status).toBe("ok");
    expect(service.store.getCredential(routineCred.credential.id)?.status).toBe("out_of_credit");

    recoverCredentialFromTurnSuccess(service, {
      botId: "bot-split",
      modelSlot: "routineCheap",
      status: "done",
      finishedAt: 1_750_000_009_000,
    });
    expect(service.store.getCredential(routineCred.credential.id)?.status).toBe("ok");
  });
});

describe("Host daemon live turn status transitions (Bot & Routine turns)", () => {
  test("OpenAI 429 insufficient_quota during a Bot turn marks credential out_of_credit with add_credit fix", async () => {
    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("sigo_probe_echo")) return openAiProbeOk();
      return Response.json(
        {
          error: {
            message: "You exceeded your current quota, please check your plan and billing details.",
            type: "insufficient_quota",
            code: "insufficient_quota",
          },
        },
        { status: 429 },
      );
    };

    const { bots, models } = await startTestHostDaemon({
      loginShell: fakeLoginShell({}),
      fetchFn: stubFetch,
    });
    const bot = (
      await createBot(bots, { name: "Iris", preset: "blank", avatar: { seed: 1, tone: 1 } })
    ).bot;
    const connected = await connectModelCredential(models, {
      provider: "openai",
      apiKey: "sk-proj-openai-runtime-1234",
      botId: bot.id,
    });
    expect(connected.readiness?.state).toBe("ready");

    await sendBotMessage(bots, { botId: bot.id, text: "Run report", operationId: "op-oai-quota" });

    await expect
      .poll(async () => (await getBot(bots, bot.id)).modelReadiness, { timeout: 8_000 })
      .toMatchObject({
        state: "limit_reached",
        credentialId: connected.credential.id,
        fix: {
          kind: "add_credit",
          credentialId: connected.credential.id,
          providerName: "OpenAI",
          billingUrl: "https://platform.openai.com/settings/organization/billing/overview",
        },
      });

    const overview = await getModelAccessOverview(models, { botId: bot.id });
    expect(overview.credentials[0]?.status).toBe("out_of_credit");
  });

  test("Routine turn encountering Kimi exceeded_current_quota_error sets out_of_credit, and Routine auth failure sets invalid_key", async () => {
    let turnBehavior: "kimi_quota" | "kimi_auth" | "ok" = "kimi_quota";
    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("sigo_probe_echo")) return openAiProbeOk();
      if (turnBehavior === "kimi_quota") {
        return Response.json(
          {
            error: {
              type: "exceeded_current_quota_error",
              message: "Your account has insufficient balance, please recharge.",
            },
          },
          { status: 429 },
        );
      }
      if (turnBehavior === "kimi_auth") {
        return Response.json(
          { error: { type: "invalid_authentication_error", message: "Invalid Authentication" } },
          { status: 401 },
        );
      }
      return openAiSseReply("kimi-k2.5", "Routine check passed.");
    };

    const { bots, models, routines } = await startTestHostDaemon({
      loginShell: fakeLoginShell({}),
      fetchFn: stubFetch,
    });
    const bot = (
      await createBot(bots, { name: "Iris", preset: "blank", avatar: { seed: 2, tone: 2 } })
    ).bot;
    const connected = await connectModelCredential(models, {
      provider: "kimi",
      apiKey: "sk-kimi-runtime-5678",
      botId: bot.id,
    });
    const createdRoutine = await createRoutine(routines, {
      botId: bot.id,
      name: "Hourly status check",
      instructions: "Reply with a short status check.",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      modelSlot: "routineCheap",
    });

    // 1. Routine hits Kimi exceeded_current_quota_error -> out_of_credit.
    await runRoutineNow(routines, { routineId: createdRoutine.routine.id });
    await expect
      .poll(async () => (await getBot(bots, bot.id)).modelReadiness, { timeout: 8_000 })
      .toMatchObject({
        state: "limit_reached",
        credentialId: connected.credential.id,
        fix: {
          kind: "add_credit",
          credentialId: connected.credential.id,
          providerName: "Kimi",
          billingUrl: "https://platform.moonshot.ai/console/pay",
        },
      });

    // 2. Switch Bot to DeepSeek, run Routine hitting 401 -> invalid_key.
    const deepseek = await connectModelCredential(models, {
      provider: "deepseek",
      apiKey: "sk-deepseek-routine-9999",
      botId: bot.id,
    });
    await updateModelSlots(models, {
      botId: bot.id,
      brain: {
        mode: "byok_api",
        provider: "deepseek",
        modelId: "deepseek-chat",
        credentialId: deepseek.credential.id,
      },
    });
    turnBehavior = "kimi_auth";
    await runRoutineNow(routines, { routineId: createdRoutine.routine.id });
    await expect
      .poll(async () => (await getBot(bots, bot.id)).modelReadiness, { timeout: 8_000 })
      .toMatchObject({
        state: "credential_rejected",
        credentialId: deepseek.credential.id,
        fix: { kind: "replace_key", credentialId: deepseek.credential.id },
      });

    // 3. Switch Bot to OpenRouter (valid), set status to unverified in DB to simulate migrated key,
    // then run a successful Routine turn and verify status auto-recovers to ok.
    const openrouter = await connectModelCredential(models, {
      provider: "openrouter",
      apiKey: "sk-or-routine-ok-1234",
      botId: bot.id,
    });
    const botsDb = openNodeSqliteStore(join(root, "state", "bots.sqlite"));
    try {
      botsDb.run(
        "UPDATE model_credentials SET status = 'unverified' WHERE id = ?",
        openrouter.credential.id,
      );
    } finally {
      botsDb.close();
    }
    expect(
      (await getModelAccessOverview(models, { botId: bot.id })).credentials.find(
        (c) => c.id === openrouter.credential.id,
      )?.status,
    ).toBe("unverified");

    turnBehavior = "ok";
    await runRoutineNow(routines, { routineId: createdRoutine.routine.id });
    await expect
      .poll(
        async () =>
          (await getModelAccessOverview(models, { botId: bot.id })).credentials.find(
            (c) => c.id === openrouter.credential.id,
          )?.status,
        { timeout: 8_000 },
      )
      .toBe("ok");
  });

  test("Anthropic 400 credit balance low during a Bot turn marks credential out_of_credit", async () => {
    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("sigo_probe_echo")) return anthropicProbeOk();
      return Response.json(
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "Your credit balance is too low to access the Anthropic API.",
          },
        },
        { status: 400 },
      );
    };

    const { bots, models } = await startTestHostDaemon({
      loginShell: fakeLoginShell({}),
      fetchFn: stubFetch,
    });
    const bot = (
      await createBot(bots, { name: "Iris", preset: "blank", avatar: { seed: 3, tone: 3 } })
    ).bot;
    const connected = await connectModelCredential(models, {
      provider: "anthropic",
      apiKey: "sk-ant-billing-1234",
      botId: bot.id,
    });

    await sendBotMessage(bots, { botId: bot.id, text: "Draft notes", operationId: "op-anth-bill" });

    await expect
      .poll(async () => (await getBot(bots, bot.id)).modelReadiness, { timeout: 8_000 })
      .toMatchObject({
        state: "limit_reached",
        credentialId: connected.credential.id,
        fix: {
          kind: "add_credit",
          credentialId: connected.credential.id,
          providerName: "Anthropic",
          billingUrl: "https://console.anthropic.com/settings/billing",
        },
      });
  });

  test("out_of_credit automatically recovers on the next Bot turn and next Routine turn once credit is restored", async () => {
    let billed = false;
    let probeCount = 0;
    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("sigo_probe_echo")) {
        probeCount += 1;
        if (!billed && probeCount > 1) {
          return Response.json(
            {
              error: {
                message: "You exceeded your current quota.",
                type: "insufficient_quota",
                code: "insufficient_quota",
              },
            },
            { status: 429 },
          );
        }
        return openAiProbeOk();
      }
      if (!billed) {
        return Response.json(
          {
            error: {
              message: "You exceeded your current quota.",
              type: "insufficient_quota",
              code: "insufficient_quota",
            },
          },
          { status: 429 },
        );
      }
      return openAiSseReply("gpt-5.4", "Credit restored and ready.");
    };

    const { bots, models, routines } = await startTestHostDaemon({
      loginShell: fakeLoginShell({}),
      fetchFn: stubFetch,
    });
    const bot = (
      await createBot(bots, { name: "Iris", preset: "blank", avatar: { seed: 4, tone: 4 } })
    ).bot;
    const connected = await connectModelCredential(models, {
      provider: "openai",
      apiKey: "sk-proj-openai-recover-1234",
      botId: bot.id,
    });

    // 1. First Bot turn hits insufficient_quota -> out_of_credit.
    await sendBotMessage(bots, { botId: bot.id, text: "First try", operationId: "op-rec-1" });
    await expect
      .poll(async () => (await getBot(bots, bot.id)).modelReadiness?.state, { timeout: 8_000 })
      .toBe("limit_reached");

    // 2. While still out of credit, next Bot send re-probes, stays out_of_credit, and refuses cleanly.
    await expect(
      sendBotMessage(bots, { botId: bot.id, text: "Still empty", operationId: "op-rec-2" }),
    ).rejects.toThrow(/412|model_not_ready/);
    expect((await getModelAccessOverview(models, { botId: bot.id })).credentials[0]?.status).toBe(
      "out_of_credit",
    );

    // 3. User tops up credit -> next Bot send auto-recovers credential to ok and answers!
    billed = true;
    await sendBotMessage(bots, {
      botId: bot.id,
      text: "Try after top-up",
      operationId: "op-rec-3",
    });
    await expect
      .poll(async () => (await getBot(bots, bot.id)).modelReadiness?.state, { timeout: 8_000 })
      .toBe("ready");
    await expect
      .poll(
        async () =>
          (await getBot(bots, bot.id)).items.some(
            (item) =>
              item.kind === "assistant_message" &&
              item.parts.some((p) => p.kind === "text" && p.text.includes("Credit restored")),
          ),
        { timeout: 8_000 },
      )
      .toBe(true);
    expect((await getModelAccessOverview(models, { botId: bot.id })).credentials[0]?.status).toBe(
      "ok",
    );

    // 4. Mark out_of_credit again (simulating quota exhaustion), then top up and run a Routine turn.
    billed = false;
    const routine = await createRoutine(routines, {
      botId: bot.id,
      name: "Billing recovery check",
      instructions: "Confirm status.",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      modelSlot: "routineCheap",
    });
    await runRoutineNow(routines, { routineId: routine.routine.id });
    await expect
      .poll(
        async () =>
          (await getModelAccessOverview(models, { botId: bot.id })).credentials.find(
            (c) => c.id === connected.credential.id,
          )?.status,
        { timeout: 8_000 },
      )
      .toBe("out_of_credit");

    billed = true;
    const recoveredRun = await runRoutineNow(routines, { routineId: routine.routine.id });
    expect(recoveredRun.executed).toBe(true);
    await expect
      .poll(
        async () =>
          (await getModelAccessOverview(models, { botId: bot.id })).credentials.find(
            (c) => c.id === connected.credential.id,
          )?.status,
        { timeout: 8_000 },
      )
      .toBe("ok");
  });

  test("migrated unverified keys are explicitly probed before first Bot or Routine turn (valid, invalid, and tool-unsupported)", async () => {
    let probeOutcome: "ok" | "invalid_key" | "tool_unsupported" = "ok";
    const probeUrls: string[] = [];
    const stubFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("sigo_probe_echo")) {
        probeUrls.push(url);
        if (probeOutcome === "invalid_key") {
          return Response.json({ error: { message: "Invalid key" } }, { status: 401 });
        }
        if (probeOutcome === "tool_unsupported") {
          return Response.json({
            id: "chatcmpl_no_tools",
            choices: [
              { index: 0, finish_reason: "stop", message: { role: "assistant", content: "hi" } },
            ],
          });
        }
        return openAiProbeOk();
      }
      return openAiSseReply("gpt-5.4", "First-use verified reply.");
    };

    const { bots, models, routines } = await startTestHostDaemon({
      loginShell: fakeLoginShell({}),
      fetchFn: stubFetch,
    });
    const bot = (
      await createBot(bots, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } })
    ).bot;
    const connected = await connectModelCredential(models, {
      provider: "openai",
      apiKey: "sk-proj-migrated-1111",
      botId: bot.id,
    });

    const markUnverified = () => {
      const db = openNodeSqliteStore(join(root, "state", "bots.sqlite"));
      try {
        db.run(
          "UPDATE model_credentials SET status = 'unverified' WHERE id = ?",
          connected.credential.id,
        );
      } finally {
        db.close();
      }
    };

    // 1. Valid migrated key: first Bot turn explicitly sends sigo_probe_echo before answering and transitions to ok.
    markUnverified();
    const probesBeforeBot = probeUrls.length;
    await sendBotMessage(bots, { botId: bot.id, text: "Hello migrated", operationId: "op-mig-1" });
    expect(probeUrls.length).toBeGreaterThan(probesBeforeBot);
    expect((await getModelAccessOverview(models, { botId: bot.id })).credentials[0]?.status).toBe(
      "ok",
    );
    await expect
      .poll(
        async () =>
          (await getBot(bots, bot.id)).items.some(
            (item) =>
              item.kind === "assistant_message" &&
              item.parts.some((p) => p.kind === "text" && p.text.includes("First-use verified")),
          ),
        { timeout: 8_000 },
      )
      .toBe(true);

    // 2. Invalid migrated key: first Bot turn probes -> marks invalid_key -> refuses cleanly with 412.
    markUnverified();
    probeOutcome = "invalid_key";
    const probesBeforeInvalid = probeUrls.length;
    await expect(
      sendBotMessage(bots, { botId: bot.id, text: "Invalid migrated", operationId: "op-mig-2" }),
    ).rejects.toThrow(/412|model_not_ready/);
    expect(probeUrls.length).toBeGreaterThan(probesBeforeInvalid);
    expect((await getModelAccessOverview(models, { botId: bot.id })).credentials[0]?.status).toBe(
      "invalid_key",
    );

    // 3. Tool-unsupported migrated key: first Bot turn probes -> fails cleanly with tool_unsupported without answering.
    markUnverified();
    probeOutcome = "tool_unsupported";
    const probesBeforeNoTools = probeUrls.length;
    await expect(
      sendBotMessage(bots, { botId: bot.id, text: "No tools migrated", operationId: "op-mig-3" }),
    ).rejects.toThrow(/tool_unsupported|400/);
    expect(probeUrls.length).toBeGreaterThan(probesBeforeNoTools);

    // 4. Valid migrated key on Routine turn: explicitly probes before running Routine and marks ok.
    markUnverified();
    probeOutcome = "ok";
    const probesBeforeRoutine = probeUrls.length;
    const routine = await createRoutine(routines, {
      botId: bot.id,
      name: "Migrated key routine",
      instructions: "Say ok.",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      modelSlot: "routineCheap",
    });
    const run = await runRoutineNow(routines, { routineId: routine.routine.id });
    expect(run.executed).toBe(true);
    expect(probeUrls.length).toBeGreaterThan(probesBeforeRoutine);
    expect((await getModelAccessOverview(models, { botId: bot.id })).credentials[0]?.status).toBe(
      "ok",
    );
  });
});

describe("test-only provider base URL override guard", () => {
  test("ignores overrides outside test mode, rejects managed daemons, and refuses non-loopback URLs", () => {
    const validLoopback = JSON.stringify({ anthropic: "http://127.0.0.1:4321" });
    expect(
      readProviderBaseUrlOverrides({ SIGO_MODEL_PROVIDER_BASE_URLS: validLoopback }),
    ).toBeUndefined();
    expect(
      readProviderBaseUrlOverrides({
        SIGO_TEST_MODE: "1",
        SIGO_DAEMON_MANAGED: "1",
        SIGO_MODEL_PROVIDER_BASE_URLS: validLoopback,
      }),
    ).toBeUndefined();
    expect(
      readProviderBaseUrlOverrides({
        SIGO_TEST_MODE: "1",
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: "https://evil.example.com/v1" }),
      }),
    ).toBeUndefined();
    expect(
      readProviderBaseUrlOverrides({
        SIGO_TEST_MODE: "1",
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({
          anthropic: "http://127.0.0.1:4321",
          openai: "http://localhost:4322/v1",
          kimi: "http://[::1]:4323/v1",
        }),
      }),
    ).toEqual({
      anthropic: "http://127.0.0.1:4321",
      openai: "http://localhost:4322/v1",
      kimi: "http://[::1]:4323/v1",
    });
  });
});
