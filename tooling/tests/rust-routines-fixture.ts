import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  createRoutineResponseSchema,
  getRoutineResponseSchema,
  runRoutineNowResponseSchema,
} from "../../contexts/routines/src/contract.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { startFakeModelProvider, type AnthropicReply } from "./fake-model-provider.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { localOwnerFetch, type LocalOwnerFetch } from "./local-environment.ts";

export async function fetchRoutineDetail(owner: LocalOwnerFetch, routineId: string) {
  const response = await owner("/api/routines/get", { routineId });
  expect(response.status).toBe(200);
  return getRoutineResponseSchema.parse(await response.json());
}

export async function reporter() {
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-routine-turn-");
  const stateDirectory = join(root, "state");
  const apiKey = "sk-ant-e2e-routine";
  const requests: { reply: AnthropicReply; body: string }[] = [];
  const model = await startFakeModelProvider({
    validApiKeys: [apiKey],
    onAnthropicReply(reply, body) {
      requests.push({ reply, body: JSON.stringify(body) });
    },
  });
  const core = process.env.SIGO_TEST_HC
    ? await startCore(join(root, "core"), "routine-reporter").catch(async (error: unknown) => {
        await cleanUp(
          () => model.close(),
          () => rmSync(root, { recursive: true, force: true }),
        );
        throw error;
      })
    : undefined;
  const env = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: stateDirectory,
    HC_SOCKET: core?.socketPath ?? join(root, "absent-core.sock"),
    SIGO_TEST_MODE: "1",
    SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: model.baseUrl }),
  };
  const daemon = runHostDaemon(env);
  const close = (activeDaemon = daemon) =>
    cleanUp(
      () => activeDaemon.stop(),
      () => core?.stop(),
      () => model.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  try {
    const owner = await localOwnerFetch(stateDirectory, await daemon.origin);
    await expect.poll(async () => (await owner("/api/bots")).status, { timeout: 20000 }).toBe(200);
    const created = await owner("/api/bots/create", {
      name: "Reporter",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });
    const { bot } = z
      .object({
        bot: z.object({
          id: z.string(),
          ownerConversationId: z.string(),
          needsYouCount: z.number(),
        }),
      })
      .parse(await created.json());
    const botId = bot.id;
    expect(
      (
        await owner("/api/models/credentials/connect", {
          botId,
          provider: "anthropic",
          modelId: "claude-haiku-4-5",
          apiKey,
        })
      ).ok,
    ).toBe(true);
    const { routine } = createRoutineResponseSchema.parse(
      await (
        await owner("/api/routines/create", {
          botId,
          name: "Morning brief",
          instructions: "Review the amber ledger.",
          trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 3600000 },
          cooldownMs: 3600000,
        })
      ).json(),
    );
    const start = async () => {
      const response = await owner("/api/routines/run-now", { routineId: routine.id });
      const { turnId } = runRoutineNowResponseSchema.parse(await response.json());
      return async () =>
        (await fetchRoutineDetail(owner, routine.id)).hits.find((hit) => hit.turnId === turnId);
    };
    return {
      env,
      owner,
      stateDirectory,
      daemon,
      model,
      requests,
      botId,
      bot,
      routine,
      root,
      start,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
