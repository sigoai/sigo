import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBot, getBot, sendBotMessage, type BotApiTransport } from "@sigo/bots/client";
import { botReplyText, BOT_API_PATHS } from "@sigo/bots/contract";
import {
  getModelAccessOverview,
  updateModelSlots,
  type ModelAccessApiTransport,
} from "@sigo/model-access/client";
import type { LoginShellPort } from "@sigo/model-access/server";
import { createRoutine, runRoutineNow, type RoutineApiTransport } from "@sigo/routines/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemonOptions } from "../src/daemon.ts";
import {
  codingPlanSelection,
  createFakeCodingPlan,
  fakeLoginShell,
  type FakeCodingPlan,
} from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const cleanups: Array<() => Promise<void> | void> = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-send-readiness-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(join(assets, "index.html"), "<!doctype html><html><body></body></html>");
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  rmSync(root, { recursive: true, force: true });
});

/** A login shell the test can change (an agent installed outside Sigo) and whose probes it counts. */
function countingLoginShell(initial: LoginShellPort) {
  let current = initial;
  let runs = 0;
  return {
    port: {
      run(command: string) {
        runs += 1;
        return current.run(command);
      },
    } satisfies LoginShellPort,
    set(next: LoginShellPort) {
      current = next;
    },
    get runs() {
      return runs;
    },
  };
}

async function startTestHostDaemon(
  modelAccess: NonNullable<HostDaemonOptions["modelAccess"]>,
  routines?: HostDaemonOptions["routines"],
) {
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory: join(root, "state"),
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    modelAccess,
    ...(routines !== undefined && { routines }),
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
  const api: BotApiTransport & ModelAccessApiTransport & RoutineApiTransport = {
    postJson: json,
    openStream: post,
  };
  return { api, post };
}

function withFake(plan: FakeCodingPlan) {
  return { loginShell: plan.loginShell, cliSubprocess: plan.cliSubprocess };
}

async function newBot(api: BotApiTransport, name = "Iris") {
  return (await createBot(api, { name, preset: "blank", avatar: { seed: 3, tone: 2 } })).bot;
}

describe("sending to a Bot whose model is not Ready (ADR-0057)", () => {
  test("a Bot with No model refuses the send: no turn, no conversation item, no scripted reply", async () => {
    const plan = createFakeCodingPlan({ installed: [] });
    const { api, post } = await startTestHostDaemon(withFake(plan));
    const bot = await newBot(api);
    const before = await getBot(api, bot.id);
    expect(before.modelReadiness?.state).toBe("no_model");

    const response = await post(BOT_API_PATHS.message, {
      botId: bot.id,
      text: "Hello",
      operationId: "op-no-model",
    });

    expect(response.status).toBe(412);
    expect(await response.json()).toMatchObject({
      error: "model_not_ready",
      modelReadiness: { state: "no_model", fix: { kind: "open_model_settings" } },
      normalizedError: { kind: "no_model", code: "no_model", retryable: false },
    });
    const after = await getBot(api, bot.id);
    expect(after.items).toEqual(before.items);
    expect(after.activeTurn).toBeNull();
    expect(after.decisionCards).toEqual([]);
    expect(plan.recordedRequests).toHaveLength(0);
  });

  test("a Bot whose coding plan is not installed refuses the send: no turn, no conversation item, the readiness in the reply", async () => {
    const plan = createFakeCodingPlan({ installed: [] });
    const { api, post } = await startTestHostDaemon(withFake(plan));
    const bot = await newBot(api);
    await updateModelSlots(api, codingPlanSelection("codex", bot.id));
    const before = await getBot(api, bot.id);

    const response = await post(BOT_API_PATHS.message, {
      botId: bot.id,
      text: "Hello",
      operationId: "op-not-found",
    });

    expect(response.status).toBe(412);
    expect(await response.json()).toMatchObject({
      error: "model_not_ready",
      modelReadiness: { state: "not_found", fix: { kind: "install", codingPlan: "codex" } },
      normalizedError: { kind: "cli_unavailable", billingMode: "subscription_cli" },
    });
    const after = await getBot(api, bot.id);
    expect(after.items).toEqual(before.items);
    expect(after.activeTurn).toBeNull();
    expect(after.decisionCards).toEqual([]);
    expect(plan.recordedRequests).toHaveLength(0);
  });

  test("a signed-out coding plan refuses the send with its Sign in fix and adds nothing", async () => {
    const plan = createFakeCodingPlan({ installed: [] });
    const { api, post } = await startTestHostDaemon({
      ...withFake(plan),
      loginShell: fakeLoginShell({ codex: { status: "sign_in_required" } }),
    });
    const bot = await newBot(api);
    await updateModelSlots(api, codingPlanSelection("codex", bot.id));
    const before = await getBot(api, bot.id);

    const response = await post(BOT_API_PATHS.message, {
      botId: bot.id,
      text: "Hello",
      operationId: "op-sign-in",
    });

    expect(response.status).toBe(412);
    expect(await response.json()).toMatchObject({
      error: "model_not_ready",
      modelReadiness: {
        state: "sign_in_required",
        fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
      },
      normalizedError: { kind: "sign_in_required", billingMode: "subscription_cli" },
    });
    const after = await getBot(api, bot.id);
    expect(after.items).toEqual(before.items);
    expect(after.decisionCards).toEqual([]);
    expect(plan.recordedRequests).toHaveLength(0);
  });

  test("a refused send runs discovery again, so an agent installed outside Sigo answers the same send", async () => {
    const plan = createFakeCodingPlan({ installed: [] });
    const shell = countingLoginShell(fakeLoginShell({}));
    const { api, post } = await startTestHostDaemon({ ...withFake(plan), loginShell: shell.port });
    const bot = await newBot(api);
    await updateModelSlots(api, codingPlanSelection("codex", bot.id));

    const probesBefore = shell.runs;
    const refused = await post(BOT_API_PATHS.message, {
      botId: bot.id,
      text: "Hello",
      operationId: "op-refused",
    });
    expect(refused.status).toBe(412);
    expect(shell.runs).toBeGreaterThan(probesBefore);

    shell.set(fakeLoginShell({ codex: {} }));
    plan.queueResponses([{ kind: "text", text: "Hi, I am here." }]);
    const sent = await sendBotMessage(api, { botId: bot.id, text: "Hello", operationId: "op-ok" });

    expect(sent.userItem).toMatchObject({ kind: "user_message", text: "Hello" });
    await expect
      .poll(async () =>
        (await getBot(api, bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Hi, I am here.",
        ),
      )
      .toBe(true);
  });
});

describe("a new Bot picks its model (ADR-0057)", () => {
  test("it takes the first Ready coding plan in the order Claude Code, Codex, Antigravity", async () => {
    const { api } = await startTestHostDaemon({
      loginShell: fakeLoginShell({
        "claude-code": { status: "sign_in_required" },
        codex: {},
        antigravity: {},
      }),
    });

    const created = await createBot(api, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 3, tone: 2 },
    });

    expect(created.modelReadiness).toMatchObject({ state: "ready", codingPlan: "codex" });
    const overview = await getModelAccessOverview(api, { botId: created.bot.id });
    expect(overview.botModel?.brain).toMatchObject({ mode: "subscription_cli", cliKind: "codex" });
    expect((await getBot(api, created.bot.id)).modelReadiness?.state).toBe("ready");
  });

  test("Claude Code wins when every coding plan is Ready", async () => {
    const { api } = await startTestHostDaemon({
      loginShell: fakeLoginShell({ "claude-code": {}, codex: {}, antigravity: {} }),
    });

    const created = await createBot(api, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 3, tone: 2 },
    });

    expect(created.modelReadiness).toMatchObject({ state: "ready", codingPlan: "claude-code" });
  });

  test("with no Ready coding plan the new Bot has No model", async () => {
    const { api } = await startTestHostDaemon({
      loginShell: fakeLoginShell({ codex: { status: "sign_in_required" } }),
    });

    const created = await createBot(api, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 3, tone: 2 },
    });

    expect(created.modelReadiness).toMatchObject({ state: "no_model" });
    const overview = await getModelAccessOverview(api, { botId: created.bot.id });
    expect(overview.botModel).toBeUndefined();
  });

  test("a Bot that picked a coding plan answers its first message through it", async () => {
    const plan = createFakeCodingPlan({ installed: ["antigravity"] });
    const { api } = await startTestHostDaemon(withFake(plan));
    const bot = await newBot(api);
    plan.queueResponses([{ kind: "text", text: "Ready to help." }]);

    await sendBotMessage(api, { botId: bot.id, text: "Hello", operationId: "op-first" });

    await expect
      .poll(async () =>
        (await getBot(api, bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Ready to help.",
        ),
      )
      .toBe(true);
    expect(plan.recordedRequests[0]?.adapter).toBe("antigravity-acp");
  });
});

describe("Routines follow the Bot model (ADR-0057)", () => {
  test("a Routine runs on the Bot model the owner switched to when no Routine model was set", async () => {
    const plan = createFakeCodingPlan({ installed: ["claude-code", "codex"] });
    const { api } = await startTestHostDaemon(withFake(plan));
    const bot = await newBot(api);
    // The new Bot picked Claude Code; the owner then switches the Bot model to Codex only.
    await updateModelSlots(api, {
      botId: bot.id,
      brain: codingPlanSelection("codex", bot.id).brain,
    });

    const overview = await getModelAccessOverview(api, { botId: bot.id });
    expect(overview.botModel?.routineCheap).toMatchObject({ cliKind: "codex" });

    const routine = await createRoutine(api, {
      botId: bot.id,
      name: "Morning triage",
      instructions: "Summarize open priorities concisely.",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      modelSlot: "routineCheap",
      cooldownMs: 300_000,
    });
    plan.queueResponses([{ kind: "text", text: "Nothing urgent." }]);
    const run = await runRoutineNow(api, { routineId: routine.routine.id });

    expect(run.executed).toBe(true);
    expect(plan.recordedRequests.at(-1)?.adapter).toBe("codex-app-server");
  });

  test("a Routine model the owner set on its own stays when the Bot model changes", async () => {
    const plan = createFakeCodingPlan({ installed: ["claude-code", "codex"] });
    const { api } = await startTestHostDaemon(withFake(plan));
    const bot = await newBot(api);
    const codex = codingPlanSelection("codex", bot.id).brain;
    const claude = codingPlanSelection("claude-code", bot.id).brain;
    await updateModelSlots(api, { botId: bot.id, brain: claude, routineCheap: codex });

    await updateModelSlots(api, { botId: bot.id, brain: codex });
    await updateModelSlots(api, { botId: bot.id, brain: claude });

    const overview = await getModelAccessOverview(api, { botId: bot.id });
    expect(overview.botModel?.routineCheap).toMatchObject({ cliKind: "codex" });
  });
});
