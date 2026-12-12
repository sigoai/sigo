import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelAccessService } from "@sigo/model-access/server";
import { afterEach, describe, expect, test } from "vitest";

import { createBotTurnLog } from "../src/bot-turn-log.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function newTurnLog() {
  const dir = mkdtempSync(join(tmpdir(), "sigo-turn-log-"));
  dirs.push(dir);
  const modelAccess: Pick<ModelAccessService, "getBotModel" | "resolveBotModel"> = {
    getBotModel: () => undefined,
    resolveBotModel: () => ({ ok: true, model: { provider: "codex-app-server", modelId: "m" } }),
  };
  return createBotTurnLog({ stateDirectory: dir, modelAccess });
}

describe("Bot turn log keys coding plan reports by turn (ADR-0057)", () => {
  test("a failed turn never shows the exit code and output of an earlier turn", () => {
    const log = newTurnLog();
    log.recordTurnStarted({ botId: "bot_1", turnId: "turn_a", kind: "user", modelSlot: "brain" });
    log.recordCliReport({
      botId: "bot_1",
      adapter: "codex-app-server",
      modelId: "gpt-5-codex",
      outcome: "error",
      errorCode: "process_error",
      exitCode: 1,
      stderrTail: ["turn a output"],
      durationMs: 10,
      finishedAt: Date.now(),
    });
    expect(
      log.describeTurnFailure({ botId: "bot_1", turnId: "turn_a", reason: "model_error" }),
    ).toMatchObject({ failureCode: "process_exit", outputTail: ["turn a output"] });
    log.recordTurnSettled({
      botId: "bot_1",
      turnId: "turn_a",
      kind: "user",
      modelSlot: "brain",
      status: "failed",
      startedAt: 1,
      finishedAt: 2,
    });

    log.recordTurnStarted({ botId: "bot_1", turnId: "turn_b", kind: "user", modelSlot: "brain" });
    expect(
      log.describeTurnFailure({ botId: "bot_1", turnId: "turn_b", reason: "model_error" }),
    ).toBeUndefined();
  });
});
