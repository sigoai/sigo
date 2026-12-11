import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hasUntrustedContentWrapper } from "@sigo/bot-tooling";
import {
  answerDecisionCard,
  createBot,
  getBot,
  sendBotMessage,
  type BotApiTransport,
} from "@sigo/bots/client";
import { createDefaultBotResponder } from "@sigo/bots/server";
import {
  encodeBase64,
  sealWebhookPayload,
  type SealedWebhookDelivery,
} from "@sigo/cloud-environments/contract";
import {
  clearQuotaWindow,
  reportQuotaWindow,
  updateModelSlots,
  type ModelAccessApiTransport,
} from "@sigo/model-access/client";
import {
  checkConditions,
  claimProposalWebhookUrl,
  createRoutine,
  getRoutine,
  ingestSealedWebhook,
  listRoutines,
  runRoutineNow,
  setBotRoutineMute,
  updateRoutine,
  type RoutineApiTransport,
} from "@sigo/routines/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startCompanion, type Companion } from "../src/daemon.ts";
import {
  createRoutineAwareBotResponder,
  type CompanionRoutinesTestOptions,
} from "../src/routines-runtime.ts";
import {
  createFakeCodingPlan,
  withCodingPlanForNewBots,
  type FakeCodingPlan,
} from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const running: Companion[] = [];
const stubServers: Server[] = [];

async function startStubServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<{ readonly url: string; readonly server: Server }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      handler(req, res, Buffer.concat(chunks).toString("utf8"));
    });
  });
  stubServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP address.");
  return { url: `http://127.0.0.1:${addr.port}`, server };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-companion-routines-"));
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
  for (const companion of running.splice(0)) await companion.stop();
  for (const server of stubServers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  rmSync(root, { recursive: true, force: true });
});

async function startTestCompanion(options?: {
  stateDirectory?: string;
  codingPlan?: FakeCodingPlan;
  serviceOrigin?: URL;
  routines?: CompanionRoutinesTestOptions;
}) {
  const stateDirectory = options?.stateDirectory ?? join(root, "state");
  const started = await startCompanion({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    ...(options?.serviceOrigin && { serviceOrigin: options.serviceOrigin }),
    ...(options?.codingPlan && {
      modelAccess: {
        loginShell: options.codingPlan.loginShell,
        cliSubprocess: options.codingPlan.cliSubprocess,
      },
    }),
    ...(options?.routines && { routines: options.routines }),
  });
  if (started.kind !== "started") throw new Error("Companion failed to start.");
  running.push(started.companion);

  const launchUrl = started.companion.localWorkbenchUrl();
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

  const baseTransport: BotApiTransport & RoutineApiTransport & ModelAccessApiTransport = {
    async postJson(path, body, signal) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookie,
        },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`HTTP ${response.status} on ${path}: ${text}`);
      }
      return response.json();
    },
    async openStream(path, body, signal) {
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
    },
  };
  const transport = options?.codingPlan
    ? withCodingPlanForNewBots(baseTransport, { origin, cookie })
    : baseTransport;

  return { companion: started.companion, stateDirectory, transport };
}

describe("Companion Routines integration (SIGO-377)", () => {
  test("Schedule ticks execute with RoutineView, expose getNextScheduledWakeAt, and honor push Cooldown and Bot mute without suppressing conversation execution", async () => {
    let fakeNow = 1_750_000_000_000;
    const notifications: Array<{ botId: string; routineId: string; triggerSummary: string }> = [];
    const provider = createFakeCodingPlan({
      defaultResponder: createRoutineAwareBotResponder(createDefaultBotResponder()),
    });

    const { companion, transport } = await startTestCompanion({
      codingPlan: provider,
      routines: {
        now: () => fakeNow,
        tickIntervalMs: 60_000,
        onRoutineNotification: (evt) => {
          notifications.push({
            botId: evt.botId,
            routineId: evt.routine.id,
            triggerSummary: evt.triggerSummary,
          });
        },
      },
    });

    const { bot } = await createBot(transport, {
      name: "Nova",
      preset: "blank",
      avatar: { seed: 3, tone: 2 },
    });

    const created = await createRoutine(transport, {
      botId: bot.id,
      name: "Morning triage",
      instructions: "Summarize open priorities concisely.",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      modelSlot: "routineCheap",
      cooldownMs: 300_000,
    });

    // Wake timestamp exposed for CloudEnvironmentDO hibernation alarms.
    expect(companion.getNextScheduledWakeAt()).toBe(fakeNow + 60_000);

    // Run 1 -> executes, appends to single BotConversation, and dispatches push alert.
    const r1 = await runRoutineNow(transport, { routineId: created.routine.id });
    expect(r1.executed).toBe(true);
    expect(notifications).toHaveLength(1);

    // Run 2 within 5-minute cooldown -> STILL appends to BotConversation, push suppressed!
    fakeNow += 60_000;
    const r2 = await runRoutineNow(transport, { routineId: created.routine.id });
    expect(r2.executed).toBe(true);
    expect(r2.output?.pushSuppressedReason).toBe("cooldown");
    expect(notifications).toHaveLength(1);

    // Mute Bot notifications and advance past cooldown -> STILL appends to BotConversation, push suppressed!
    const muteRes = await setBotRoutineMute(transport, { botId: bot.id, muted: true });
    expect(muteRes.notificationsMuted).toBe(true);
    fakeNow += 400_000;
    const r3 = await runRoutineNow(transport, { routineId: created.routine.id });
    expect(r3.executed).toBe(true);
    expect(r3.output?.pushSuppressedReason).toBe("bot_muted");
    expect(notifications).toHaveLength(1);

    // Verify RoutineView prompt included Soul and routine_history on run 3.
    const recorded = provider.recordedRequests;
    const lastRequest = recorded[recorded.length - 1]!;
    expect(lastRequest.systemPrompt).toContain("<soul>");
    expect(lastRequest.systemPrompt).toContain("<routine_history>");

    // Verify outputs appended to Bot's single BotConversation.
    const botDetail = await getBot(transport, bot.id);
    const assistantMessages = botDetail.items.filter((i) => i.kind === "assistant_message");
    // Opening greeting + 3 routine outputs = 4 assistant messages.
    expect(assistantMessages.length).toBeGreaterThanOrEqual(4);

    // Verify Routine history API returns the 3 outputs.
    const detail = await getRoutine(transport, { routineId: created.routine.id });
    expect(detail.outputs).toHaveLength(3);
  });

  test("Condition routine makes zero LLM calls on non-hitting checks, captures Armed baseline without firing, and enforces built-in hysteresis", async () => {
    let metricValue = 12; // Already above threshold 10 on creation!
    const provider = createFakeCodingPlan({
      defaultResponder: createRoutineAwareBotResponder(createDefaultBotResponder()),
    });

    const { transport } = await startTestCompanion({
      codingPlan: provider,
      routines: {
        tickIntervalMs: 60_000,
        repositoryConditions: {
          readRepositoryCondition: async ({ metric }) => ({
            value: metricValue,
            fingerprint: String(metricValue),
            summary: `${metric}=${metricValue}`,
            checkedAt: Date.now(),
          }),
        },
      },
    });

    const { bot } = await createBot(transport, {
      name: "Sentinel",
      preset: "blank",
      avatar: { seed: 4, tone: 1 },
    });

    const { routine } = await createRoutine(transport, {
      botId: bot.id,
      name: "Repo behind check",
      instructions: "Alert when branch falls behind main.",
      trigger: {
        kind: "condition",
        source: { sourceKind: "repository", repoPath: "/repo", metric: "behind_count" },
        operator: "gte",
        threshold: 10,
        pollIntervalMs: 30_000,
      },
    });

    // 1. Initial baseline capture (12 >= 10) -> Armed, ZERO LLM calls!
    const c1 = await checkConditions(transport, { routineId: routine.id, force: true });
    expect(c1.checked[0]?.state).toBe("armed");
    expect(c1.checked[0]?.fired).toBe(false);
    expect(provider.recordedRequests).toHaveLength(0);

    // 2. Below threshold (6) -> Armed, ZERO LLM calls.
    metricValue = 6;
    await checkConditions(transport, { routineId: routine.id, force: true });
    expect(provider.recordedRequests).toHaveLength(0);

    // 3. Cross >= 10 -> fires ONCE (1 LLM call).
    metricValue = 10;
    const c3 = await checkConditions(transport, { routineId: routine.id, force: true });
    expect(c3.checked[0]?.fired).toBe(true);
    expect(c3.checked[0]?.state).toBe("triggered");
    expect(provider.recordedRequests).toHaveLength(1);

    // 4. Oscillate in deadband (9 > built-in rearm 8, then 11) -> ZERO additional LLM calls!
    metricValue = 9;
    await checkConditions(transport, { routineId: routine.id, force: true });
    metricValue = 11;
    await checkConditions(transport, { routineId: routine.id, force: true });
    expect(provider.recordedRequests).toHaveLength(1);

    // 5. Cross back across hysteresis (<= 8) -> re-arms without firing.
    metricValue = 8;
    const c5 = await checkConditions(transport, { routineId: routine.id, force: true });
    expect(c5.checked[0]?.rearmed).toBe(true);
    expect(c5.checked[0]?.state).toBe("armed");
    expect(provider.recordedRequests).toHaveLength(1);

    // 6. Cross >= 10 again -> fires 2nd LLM call!
    metricValue = 10;
    const c6 = await checkConditions(transport, { routineId: routine.id, force: true });
    expect(c6.checked[0]?.fired).toBe(true);
    expect(provider.recordedRequests).toHaveLength(2);
  });

  test("Sealed Webhook hides token from SQLite, scrubs accidental chat pastes, verifies X25519 + HMAC + 5m expiry + dedup, marks turn tainted, and coalesces bursts on quota", async () => {
    let fakeNow = 1_750_000_000_000;
    const registeredRoutes: Array<{
      routeId: string;
      ingressPublicKey: string;
      tokenHash: string;
    }> = [];

    const relayStub = await startStubServer((req, res, body) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/webhooks/routes" && req.method === "POST") {
        const parsed = JSON.parse(body) as {
          routeId: string;
          ingressPublicKey: string;
          tokenHash: string;
        };
        registeredRoutes.push(parsed);
        res.end(JSON.stringify({ routeId: parsed.routeId }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const provider = createFakeCodingPlan({
      installed: ["codex", "claude-code"],
      defaultResponder: createRoutineAwareBotResponder(createDefaultBotResponder()),
    });

    const { stateDirectory, transport } = await startTestCompanion({
      codingPlan: provider,
      serviceOrigin: new URL(relayStub.url),
      routines: {
        now: () => fakeNow,
        tickIntervalMs: 60_000,
      },
    });

    const { bot } = await createBot(transport, {
      name: "HookBot",
      preset: "blank",
      avatar: { seed: 7, tone: 3 },
    });

    const hmacSecret = "whsec_companion_test_999";
    const created = await createRoutine(transport, {
      botId: bot.id,
      name: "Sentry webhook",
      instructions: "Inspect alert payload.",
      trigger: {
        kind: "webhook",
        hmacHeader: "x-hub-signature-256",
        hmacSecret,
      },
    });

    expect(created.oneTimeWebhookUrl).toContain("/wh/wh_");
    const rawToken = created.oneTimeWebhookUrl!.split("/wh/")[1]!;
    expect(registeredRoutes).toHaveLength(1);
    const route = registeredRoutes[0]!;

    // Raw token and HMAC secret NEVER appear in bots.sqlite or subsequent listRoutines responses.
    const listed = await listRoutines(transport, { botId: bot.id });
    expect(JSON.stringify(listed)).not.toContain(rawToken);
    expect(JSON.stringify(listed)).not.toContain(hmacSecret);
    const rawSqlite = readFileSync(join(stateDirectory, "bots.sqlite"));
    expect(rawSqlite.includes(Buffer.from(rawToken))).toBe(false);
    expect(rawSqlite.includes(Buffer.from(hmacSecret))).toBe(false);

    // Accidental paste of webhook URL in chat is scrubbed before persisting or calling LLM!
    await sendBotMessage(transport, {
      botId: bot.id,
      text: `Please check ${created.oneTimeWebhookUrl} for me`,
      operationId: `op_scrub_${randomUUID()}`,
    });
    await new Promise((r) => setTimeout(r, 80));
    const afterScrub = await getBot(transport, bot.id);
    expect(JSON.stringify(afterScrub.items)).not.toContain(rawToken);
    expect(JSON.stringify(afterScrub.items)).toContain("[redacted webhook URL]");

    const seal = async (opts: {
      body: string;
      receivedAt?: number;
      deliveryHeader?: string;
      validHmac?: boolean;
    }): Promise<SealedWebhookDelivery> => {
      const bodyBytes = Buffer.from(opts.body, "utf8");
      const sig =
        opts.validHmac === false
          ? `sha256=${"f".repeat(64)}`
          : `sha256=${createHmac("sha256", hmacSecret).update(bodyBytes).digest("hex")}`;
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-hub-signature-256": sig,
        ...(opts.deliveryHeader ? { "x-github-delivery": opts.deliveryHeader } : {}),
      };
      const box = await sealWebhookPayload({
        ingressPublicKey: route.ingressPublicKey,
        routeId: route.routeId,
        payload: {
          method: "POST",
          path: "/wh/redacted",
          query: "",
          headers,
          bodyBase64: encodeBase64(new Uint8Array(bodyBytes)),
          receivedAt: opts.receivedAt ?? fakeNow,
        },
      });
      return {
        deliveryId: randomUUID(),
        routeId: route.routeId,
        botId: bot.id,
        receivedAt: opts.receivedAt ?? fakeNow,
        box,
      };
    };

    const requestsBefore = provider.recordedRequests.length;

    // 1. Expired (> 5 minutes old) -> expired, zero LLM calls.
    const expired = await ingestSealedWebhook(transport, {
      delivery: await seal({ body: '{"stale":true}', receivedAt: fakeNow - 6 * 60_000 }),
    });
    expect(expired.outcome).toBe("expired");
    expect(provider.recordedRequests).toHaveLength(requestsBefore);

    // 2. Bad HMAC -> rejected fail-closed, zero LLM calls.
    const badHmac = await ingestSealedWebhook(transport, {
      delivery: await seal({ body: '{"forged":true}', validHmac: false }),
    });
    expect(badHmac.outcome).toBe("rejected_hmac");
    expect(provider.recordedRequests).toHaveLength(requestsBefore);

    // 3. Valid sealed webhook -> processed with untrusted nonce fence!
    const ok = await ingestSealedWebhook(transport, {
      delivery: await seal({ body: '{"issue":"PAY-42"}', deliveryHeader: "gh-9001" }),
    });
    expect(ok.outcome).toBe("processed");
    expect(provider.recordedRequests).toHaveLength(requestsBefore + 1);
    const webhookPrompt = provider.recordedRequests[
      provider.recordedRequests.length - 1
    ]!.messages.map((m) => m.text).join("\n");
    expect(hasUntrustedContentWrapper(webhookPrompt)).toBe(true);

    // 4. Duplicate retry -> deduplicated!
    const dup = await ingestSealedWebhook(transport, {
      delivery: await seal({ body: '{"issue":"PAY-42"}', deliveryHeader: "gh-9001" }),
    });
    expect(dup.outcome).toBe("duplicate");
    expect(provider.recordedRequests).toHaveLength(requestsBefore + 1);

    // 5. Burst while paused on subscription quota -> coalesced into quota queue, resumed as ONE turn!
    await updateModelSlots(transport, {
      botId: bot.id,
      brain: {
        mode: "subscription_cli",
        provider: "claude-agent-sdk",
        cliKind: "claude-code",
        modelId: "claude-sonnet-4-5",
      },
      routineCheap: {
        mode: "subscription_cli",
        provider: "claude-agent-sdk",
        cliKind: "claude-code",
        modelId: "claude-haiku-4-5",
      },
    });
    await reportQuotaWindow(transport, {
      subscriptionKey: "cli:claude-code",
      reason: "5-hour rolling cap reached",
      affectedBotIds: [bot.id],
    });

    const reqBeforeBurst = provider.recordedRequests.length;
    for (let i = 1; i <= 3; i += 1) {
      const burst = await ingestSealedWebhook(transport, {
        delivery: await seal({
          body: JSON.stringify({ burst: i }),
          deliveryHeader: `burst-q-${i}`,
        }),
      });
      expect(burst.outcome).toBe("coalesced");
      expect(burst.coalescedCount).toBe(i);
    }
    expect(provider.recordedRequests).toHaveLength(reqBeforeBurst);

    // Clear quota window -> wakes ONE consolidated turn!
    await clearQuotaWindow(transport, { subscriptionKey: "cli:claude-code" });
    await new Promise((r) => setTimeout(r, 120));
    expect(provider.recordedRequests.length).toBe(reqBeforeBurst + 1);
  });

  test("Bot-proposed routine mutations open SettingsCard and reject stale edits when concurrently modified", async () => {
    const provider = createFakeCodingPlan({
      defaultResponder: createRoutineAwareBotResponder(createDefaultBotResponder()),
    });

    const { transport } = await startTestCompanion({
      codingPlan: provider,
      routines: { tickIntervalMs: 60_000 },
    });

    const { bot } = await createBot(transport, {
      name: "AutoBot",
      preset: "blank",
      avatar: { seed: 9, tone: 4 },
    });

    // 1. Ask Bot to set up a webhook routine -> opens SettingsCard; routine NOT created yet!
    await sendBotMessage(transport, {
      botId: bot.id,
      text: "Set up a webhook routine for deploy alerts",
      operationId: `op_propose_${randomUUID()}`,
    });
    await new Promise((r) => setTimeout(r, 120));

    expect((await listRoutines(transport, { botId: bot.id })).routines).toHaveLength(0);
    const botDetail = await getBot(transport, bot.id);
    const settingCard = botDetail.decisionCards.find(
      (c) =>
        c.kind === "setting" && c.payload.settingKind === "automation" && c.status === "pending",
    );
    expect(settingCard).toBeDefined();

    // 2. Confirm SettingsCard -> creates routine and stages one-time webhook URL once!
    const confirm = await answerDecisionCard(transport, {
      botId: bot.id,
      cardId: settingCard!.id,
      expectedVersion: settingCard!.version,
      answer: { decision: "confirm" },
    });
    expect(confirm.ok).toBe(true);

    const routinesAfterCreate = (await listRoutines(transport, { botId: bot.id })).routines;
    expect(routinesAfterCreate).toHaveLength(1);
    const createdRoutine = routinesAfterCreate[0]!;

    const claimed1 = await claimProposalWebhookUrl(transport, { cardId: settingCard!.id });
    expect(claimed1.oneTimeWebhookUrl).toContain("/wh/wh_");
    const claimed2 = await claimProposalWebhookUrl(transport, { cardId: settingCard!.id });
    expect(claimed2.oneTimeWebhookUrl).toBeNull();

    // 3. Test optimistic version CAS conflict on direct update + stale Bot proposal rejection.
    const edited = await updateRoutine(transport, {
      routineId: createdRoutine.id,
      expectedVersion: createdRoutine.version,
      name: "User edited deploy alerts",
    });
    expect(edited.routine.version).toBe(createdRoutine.version + 1);

    await expect(
      updateRoutine(transport, {
        routineId: createdRoutine.id,
        expectedVersion: createdRoutine.version, // Stale version 1!
        name: "Stale overwrite attempt",
      }),
    ).rejects.toThrow(/409/);
  });
});
