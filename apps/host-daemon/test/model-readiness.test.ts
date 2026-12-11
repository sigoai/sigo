import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createBot,
  getBot,
  sendBotMessage,
  streamBots,
  type BotApiTransport,
} from "@sigo/bots/client";
import type { BotModelReadiness, BotStreamEvent } from "@sigo/bots/contract";
import {
  detectCliAgents,
  getModelAccessOverview,
  reportQuotaWindow,
  updateModelSlots,
  upsertModelCredential,
  type ModelAccessApiTransport,
} from "@sigo/model-access/client";
import type { LoginShellPort } from "@sigo/model-access/server";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemonOptions } from "../src/daemon.ts";
import { codingPlanSelection, fakeLoginShell } from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const cleanups: Array<() => Promise<void> | void> = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-readiness-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(join(assets, "index.html"), "<!doctype html><html><body></body></html>");
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  rmSync(root, { recursive: true, force: true });
});

/** A login shell whose discovery answer the test can change, like installing an agent outside Sigo. */
function switchableLoginShell(initial: LoginShellPort) {
  let current = initial;
  return {
    port: { run: (command: string) => current.run(command) } satisfies LoginShellPort,
    set(next: LoginShellPort) {
      current = next;
    },
  };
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
    if (!response.ok) throw new Error(`HTTP ${response.status} on ${path}`);
    return response.json();
  };
  const bots: BotApiTransport = { postJson: json, openStream: post };
  const models: ModelAccessApiTransport = { postJson: json };
  return { bots, models };
}

/** Collect the Bot stream's Model readiness pushes for one Bot. */
function watchReadiness(bots: BotApiTransport, botId: string) {
  const pushes: BotModelReadiness[] = [];
  const controller = new AbortController();
  void streamBots(bots, {
    botId,
    signal: controller.signal,
    onEvent(event: BotStreamEvent) {
      if (event.kind === "model_readiness_updated" && event.botId === botId) {
        pushes.push(event.modelReadiness);
      }
    },
  }).catch(() => undefined);
  cleanups.push(() => controller.abort());
  return {
    pushes,
    async latest() {
      await expect.poll(() => pushes.length).toBeGreaterThan(0);
      return pushes[pushes.length - 1];
    },
  };
}

async function newBot(bots: BotApiTransport, name = "Iris") {
  return (await createBot(bots, { name, preset: "blank", avatar: { seed: 3, tone: 2 } })).bot;
}

describe("Model readiness in the Bot view and stream (ADR-0057)", () => {
  test("a Bot without a model is No model and points at model settings", async () => {
    const { bots } = await startTestHostDaemon({
      loginShell: fakeLoginShell({ codex: { status: "sign_in_required" } }),
    });
    const bot = await newBot(bots);

    expect((await getBot(bots, bot.id)).modelReadiness).toMatchObject({
      state: "no_model",
      fix: { kind: "open_model_settings" },
    });
  });

  test("saving a coding plan that is not installed is allowed and streams Not found with install steps", async () => {
    const { bots, models } = await startTestHostDaemon({ loginShell: fakeLoginShell({}) });
    const bot = await newBot(bots);
    const watched = watchReadiness(bots, bot.id);
    // Wait until the stream is attached so the push after saving is observed.
    await expect.poll(async () => (await getBot(bots, bot.id)).bot.id).toBe(bot.id);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const saved = await updateModelSlots(models, codingPlanSelection("codex", bot.id));
    expect(saved.readiness).toMatchObject({ state: "not_found", codingPlan: "codex" });

    await expect.poll(async () => (await watched.latest())?.state).toBe("not_found");
    expect(await watched.latest()).toMatchObject({
      fix: {
        kind: "install",
        codingPlan: "codex",
        command: "npm install -g @openai/codex",
        guideUrl: "https://developers.openai.com/codex/cli",
      },
    });
    expect((await getBot(bots, bot.id)).modelReadiness?.state).toBe("not_found");
  });

  test("a signed-out coding plan is Sign in required with the agent's own login command", async () => {
    const { bots, models } = await startTestHostDaemon({
      loginShell: fakeLoginShell({ "claude-code": { status: "sign_in_required" } }),
    });
    const bot = await newBot(bots);
    const saved = await updateModelSlots(models, codingPlanSelection("claude-code", bot.id));

    expect(saved.readiness).toMatchObject({
      state: "sign_in_required",
      fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
    });
  });

  test("an Agent limit that is used up makes the Bot Limit reached with the reset time, pushed on the stream", async () => {
    const { bots, models } = await startTestHostDaemon({
      loginShell: fakeLoginShell({ codex: {} }),
    });
    const bot = await newBot(bots);
    await updateModelSlots(models, codingPlanSelection("codex", bot.id));
    const watched = watchReadiness(bots, bot.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await getBot(bots, bot.id)).modelReadiness?.state).toBe("ready");

    const resetsAt = Date.now() + 3 * 3_600_000;
    await reportQuotaWindow(models, {
      subscriptionKey: "cli:codex",
      reason: "5-hour usage limit reached",
      resetsAt,
    });

    await expect.poll(async () => (await watched.latest())?.state).toBe("limit_reached");
    expect(await watched.latest()).toMatchObject({
      codingPlan: "codex",
      fix: { kind: "wait_for_reset", resetsAt },
    });
  });

  test("discovery that runs after an agent was installed outside Sigo turns the Bot Ready", async () => {
    const shell = switchableLoginShell(fakeLoginShell({}));
    const { bots, models } = await startTestHostDaemon({ loginShell: shell.port });
    const bot = await newBot(bots);
    await updateModelSlots(models, codingPlanSelection("codex", bot.id));
    const watched = watchReadiness(bots, bot.id);
    await new Promise((resolve) => setTimeout(resolve, 100));

    shell.set(fakeLoginShell({ codex: { version: "codex 0.50.0" } }));
    await detectCliAgents(models);

    await expect.poll(async () => (await watched.latest())?.state).toBe("ready");
    const overview = await getModelAccessOverview(models, { botId: bot.id });
    expect(overview.readiness?.state).toBe("ready");
    expect(overview.codingPlans.map((plan) => [plan.codingPlan, plan.readiness.state])).toEqual([
      ["claude-code", "not_found"],
      ["codex", "ready"],
      ["antigravity", "not_found"],
    ]);
  });

  test("an API key the provider rejects during a turn makes the Bot Key rejected", async () => {
    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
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
      return Response.json(
        { error: { message: "Incorrect API key provided", type: "invalid_api_key" } },
        { status: 401 },
      );
    };
    const { bots, models } = await startTestHostDaemon({
      loginShell: fakeLoginShell({}),
      lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchFn: stubFetch,
    });
    const saved = await upsertModelCredential(models, {
      label: "Gateway",
      provider: "custom",
      mode: "custom_https",
      apiKey: "sk-live-secret-key-abcd",
      baseUrl: "https://api.example.com/v1",
      modelId: "gateway-model",
    });
    const bot = await newBot(bots);
    await updateModelSlots(models, {
      botId: bot.id,
      brain: {
        mode: "custom_https",
        provider: "custom",
        modelId: "gateway-model",
        credentialId: saved.credential.id,
      },
    });
    expect((await getBot(bots, bot.id)).modelReadiness?.state).toBe("ready");

    await sendBotMessage(bots, { botId: bot.id, text: "Hello", operationId: "op-key-1" });

    await expect
      .poll(async () => (await getBot(bots, bot.id)).modelReadiness, { timeout: 8_000 })
      .toMatchObject({
        state: "credential_rejected",
        credentialId: saved.credential.id,
        fix: { kind: "replace_key", credentialId: saved.credential.id },
      });
  });
});
