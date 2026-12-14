import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { describe, expect, test, vi } from "vitest";

import {
  createDeferred,
  createStubBrainEngine,
  createTempDir,
  verifyRecoveryIsolation,
} from "./bots-test-helpers.ts";
import { botReplyText, type BotStreamEvent } from "./contract.ts";
import { BOT_MIGRATIONS, createBotFileStore, createBotService, createBotStore } from "./server.ts";

describe("@sigo/bots server turn streaming", () => {
  test("disconnect leaves a steered turn active and Stop preserves the latest partial on reconnect", async () => {
    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots"));
    const stub = createStubBrainEngine((request) =>
      request.operationId === "raced-final"
        ? { status: "done", answerText: "The full reply arrived first." }
        : { status: "unanswered", reason: "aborted" },
    );
    const service = createBotService({
      environmentId: "env-test",
      environmentName: "Test computer",
      store: createBotStore(sqlite, files),
      files,
      engine: stub.engine,
    });

    try {
      const { bot } = await service.createBot({
        name: "Nova",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      const events: BotStreamEvent[] = [];
      const unsubscribe = service.subscribe(() => undefined);
      const { turnId } = await service.sendMessage({
        botId: bot.id,
        operationId: "initial",
        text: "Start",
      });
      unsubscribe();
      expect(service.getBot(bot.id)?.activeTurn?.turnId).toBe(turnId);
      expect(stub.submissions[0]?.aborted).toBe(false);

      service.subscribe((event) => events.push(event));
      const steer = await service.sendMessage({
        botId: bot.id,
        operationId: "steer",
        text: "Keep it brief",
      });
      expect(steer.steered).toBe(true);
      expect(stub.submissions[1]?.request.content).toBe("Keep it brief");
      const partial = (attempt: number, text: string) =>
        stub.emitStream({ kind: "partial", botId: bot.id, partId: "reply", attempt, text });
      partial(1, "Old draft");
      stub.emitStream({
        kind: "tool",
        botId: bot.id,
        callId: "scan",
        name: "Scan",
        status: "running",
      });
      partial(2, "Keep this");
      partial(1, "Late output from the old attempt");
      expect(service.getBot(bot.id)?.activeTurn?.parts).toContainEqual({
        kind: "status",
        id: "status",
        status: "writing",
      });

      const stop = { botId: bot.id, turnId };
      expect(await Promise.all([service.stopTurn(stop), service.stopTurn(stop)])).toEqual([
        { status: "stopped" },
        { status: "stopped" },
      ]);
      expect(await service.stopTurn(stop)).toEqual({ status: "noop" });
      partial(2, "Late output after Stop");
      expect(events.filter((event) => event.kind === "turn_finished")).toMatchObject([
        { turnId, status: "stopped" },
      ]);
      const snapshot = service.getBot(bot.id);
      expect(snapshot?.activeTurn).toBeNull();
      expect(snapshot?.items.slice(-3)).toMatchObject([
        {
          kind: "activity_summary",
          turnId,
          entries: [{ kind: "turn_steered" }, { toolName: "Scan" }],
        },
        { kind: "assistant_message", turnId, parts: [{ kind: "text", text: "Keep this" }] },
        { kind: "system_notice", code: "stopped", text: "Stopped" },
      ]);

      const next = await service.sendMessage({
        botId: bot.id,
        operationId: "raced-final",
        text: "Start another turn",
      });
      await expect(service.stopTurn(stop)).resolves.toEqual({ status: "noop" });
      expect(service.getBot(bot.id)?.activeTurn?.turnId).toBe(next.turnId);
      await expect(service.stopTurn({ botId: bot.id, turnId: next.turnId })).resolves.toEqual({
        status: "failed",
        reason: "finished",
      });
      expect(service.getBot(bot.id)?.items.at(-1)).toMatchObject({
        kind: "assistant_message",
        parts: [{ kind: "text", text: "The full reply arrived first." }],
      });
      expect(events.filter((event) => event.kind === "turn_finished")).toMatchObject([
        { turnId, status: "stopped" },
        { turnId: next.turnId, status: "done" },
      ]);
    } finally {
      await service.close();
      sqlite.close();
    }
  });

  test("a timed-out Stop waiting for admission never aborts the admitted turn", async () => {
    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots"));
    const stub = createStubBrainEngine();
    const admission = createDeferred<void>();
    const entered = createDeferred<void>();
    const service = createBotService({
      environmentId: "env-test",
      environmentName: "Test computer",
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
      store: createBotStore(sqlite, files),
      files,
      engine: {
        ...stub.engine,
        async submitEvent(request) {
          entered.resolve();
          await admission.promise;
          return stub.engine.submitEvent(request);
        },
      },
    });
    vi.useFakeTimers();
    try {
      const { bot } = await service.createBot({
        name: "Nova",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      const send = service.sendMessage({ botId: bot.id, operationId: "pending", text: "Start" });
      await entered.promise;
      const turnId = service.getBot(bot.id)?.activeTurn?.turnId ?? "";
      const stop = service.stopTurn({ botId: bot.id, turnId });
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(stop).resolves.toEqual({ status: "failed", reason: "still_working" });

      admission.resolve();
      await send;
      expect(stub.submissions[0]?.aborted).toBe(false);
      stub.submissions[0]?.deferred.resolve({ status: "done", answerText: "Finished" });
      await service.waitForTurnIdle(bot.id);
    } finally {
      vi.useRealTimers();
      await service.close();
      sqlite.close();
    }
  });

  test("an issued Stop stays single-flight after timing out, even if another abort throws", async () => {
    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots"));
    const stub = createStubBrainEngine();
    const abortResponse = createDeferred<void>();
    const aborts: string[] = [];
    const service = createBotService({
      environmentId: "env-test",
      environmentName: "Test computer",
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
      store: createBotStore(sqlite, files),
      files,
      engine: {
        ...stub.engine,
        async submitEvent(request) {
          const handle = await stub.engine.submitEvent(request);
          return {
            ...handle,
            abort(options) {
              if (options?.queuedOnly) return handle.abort(options);
              aborts.push(request.operationId);
              if (request.operationId === "first") throw new Error("synchronous failure");
              return abortResponse.promise.then(() => handle.abort());
            },
          };
        },
      },
    });
    vi.useFakeTimers();
    try {
      const { bot } = await service.createBot({
        name: "Nova",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      const { turnId } = await service.sendMessage({
        botId: bot.id,
        operationId: "first",
        text: "Start",
      });
      await service.sendMessage({ botId: bot.id, operationId: "steer", text: "Steer" });
      const stop = service.stopTurn({ botId: bot.id, turnId });
      await vi.advanceTimersByTimeAsync(10_000);
      const timedOut = { status: "failed", reason: "still_working" };
      await expect(stop).resolves.toEqual(timedOut);
      await expect(service.stopTurn({ botId: bot.id, turnId })).resolves.toEqual(timedOut);
      await expect(
        service.sendMessage({ botId: bot.id, operationId: "blocked", text: "Do not admit yet" }),
      ).rejects.toMatchObject({ code: "bot_stop_pending" });
      expect(aborts).toEqual(["first", "steer"]);
      expect(stub.submissions).toHaveLength(2);

      abortResponse.resolve();
      stub.submissions[0]?.deferred.resolve({ status: "unanswered", reason: "aborted" });
      await service.waitForTurnIdle(bot.id);
      await expect(service.stopTurn({ botId: bot.id, turnId })).resolves.toEqual({
        status: "noop",
      });
    } finally {
      vi.useRealTimers();
      await service.close();
      sqlite.close();
    }
  });

  test.each([
    { label: "with a durable partial", partial: "  **Draft**\n" },
    { label: "without generated text", partial: "" },
    { label: "with an unreadable partial", partial: "", failRead: true },
    { label: "with an unavailable abort", partial: "", failAbort: true },
  ])("reconciles an interrupted Bot turn $label", async ({ partial, failRead, failAbort }) => {
    const dir = createTempDir();
    const dbPath = join(dir, "bots.sqlite");
    const files = createBotFileStore(join(dir, "bots"));
    const first = openNodeSqliteStore(dbPath);
    runNamespaceMigrations(first, [BOT_MIGRATIONS]);
    const serviceOptions = {
      environmentId: "env-test",
      environmentName: "Test computer",
      files,
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
    };
    const beforeRestart = createBotService({
      ...serviceOptions,
      store: createBotStore(first, files),
      engine: createStubBrainEngine().engine,
    });

    let botId: string;
    let otherBotId: string;
    let turnId: string;
    try {
      const { bot } = await beforeRestart.createBot({
        name: "Nova",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      botId = bot.id;
      const { bot: other } = await beforeRestart.createBot({
        name: "Iris",
        preset: "blank",
        avatar: { seed: 2, tone: 1 },
      });
      otherBotId = other.id;
      await beforeRestart.sendMessage({
        botId: otherBotId,
        text: "Other work",
        operationId: "other-interrupted",
      });
      ({ turnId } = await beforeRestart.sendMessage({
        botId,
        text: "Draft an outline",
        operationId: "op-interrupted",
      }));
    } finally {
      await beforeRestart.close();
      first.close();
    }

    const reopened = openNodeSqliteStore(dbPath);
    const store = createBotStore(reopened, files);
    const restarted = createStubBrainEngine();
    const interrupted: string[] = [];
    const abortedBots: string[] = [];
    const recovered = createBotService({
      ...serviceOptions,
      store,
      engine: {
        ...restarted.engine,
        async readLiveReply(id, operationId) {
          if (id === botId && failRead) throw new Error("read failed");
          return id === botId && operationId === "op-interrupted" ? partial : undefined;
        },
        async abortBotTurns(ids) {
          abortedBots.push(...ids);
          if (failAbort && ids.includes(botId)) throw new Error("abort failed");
        },
      },
      onTurnSettled(record) {
        if (record.status === "interrupted") interrupted.push(record.turnId);
      },
    });

    try {
      await recovered.ready();
      expect(recovered.getBot(otherBotId)?.activeTurn).toBeNull();
      if (failRead || failAbort) {
        const refusal = await recovered
          .sendMessage({ botId, operationId: "blocked", text: "New work" })
          .catch((error: unknown) => error);
        await recovered.sendMessage({
          botId: otherBotId,
          operationId: "healthy",
          text: "New work",
        });
        const admitted = restarted.submissions.map(({ request }) => request.botId);
        for (const submission of restarted.submissions) {
          submission.deferred.resolve({ status: "done", answerText: "Healthy" });
        }
        await recovered.waitForTurnIdle(otherBotId);
        verifyRecoveryIsolation(refusal, admitted, otherBotId);
        return;
      }
      const snapshot = recovered.getBot(botId);
      expect(snapshot?.activeTurn).toBeNull();
      expect(
        snapshot?.items.flatMap((item) =>
          item.kind === "assistant_message" && item.turnId === turnId
            ? [botReplyText(item.parts)]
            : [],
        ),
      ).toEqual(partial ? [partial] : []);
      expect(snapshot?.decisionCards).toEqual([
        expect.objectContaining({
          kind: "error",
          status: "pending",
          payload: expect.objectContaining({
            turnId,
            cause: "interrupted",
            quote: "Draft an outline",
          }),
        }),
      ]);
      expect(interrupted).toContain(turnId);
      expect(abortedBots).toEqual(expect.arrayContaining([botId, otherBotId]));
      expect(restarted.submissions.map(({ request }) => request.content)).toEqual([]);

      // A later startup leaves the recovered history and decision card intact.
      const next = createBotService({ ...serviceOptions, store, engine: restarted.engine });
      try {
        await next.ready();
        expect(next.getBot(botId)).toEqual(snapshot);
      } finally {
        await next.close();
      }
    } finally {
      await recovered.close();
      reopened.close();
    }
  });

  test.each([false, true])(
    "streams an admitted follow-up after the first reply settles (joins queued steer: %s)",
    async (joinsSteer) => {
      const dir = createTempDir();
      const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
      runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
      const files = createBotFileStore(join(dir, "bots"));
      const stub = createStubBrainEngine();
      const queued = createDeferred<void>();
      const service = createBotService({
        environmentId: "env-test",
        environmentName: "Test computer",
        model: { provider: "sigo-faux", modelId: "faux-brain-1" },
        store: createBotStore(sqlite, files),
        files,
        engine: {
          ...stub.engine,
          async submitEvent(request) {
            const handle = await stub.engine.submitEvent(request);
            if (request.whenBusy === "followUp") queued.resolve();
            return handle;
          },
        },
      });
      let second: ReturnType<typeof service.executeSystemTurn> | undefined;
      try {
        const { bot } = await service.createBot({
          name: "Nova",
          preset: "blank",
          avatar: { seed: 1, tone: 1 },
        });
        const events: BotStreamEvent[] = [];
        service.subscribe((event) => events.push(event));
        const first = await service.sendMessage({
          botId: bot.id,
          operationId: "first",
          text: "Start",
        });
        second = service.executeSystemTurn({
          botId: bot.id,
          operationId: "follow-up",
          promptText: "Continue as a new reply",
          activitySummary: "Scheduled follow-up",
        });
        await queued.promise;
        expect(service.getBot(bot.id)?.activeTurn?.turnId).toBe(first.turnId);
        expect(stub.submissions[1]?.request.whenBusy).toBe("followUp");

        const joined = joinsSteer
          ? await service.sendMessage({
              botId: bot.id,
              operationId: "late-steer",
              text: "Also check Safari",
            })
          : undefined;
        // A steer arriving at Pi's final boundary can join the next run with a follow-up.
        stub.emitStream({
          kind: "generation_inputs",
          botId: bot.id,
          ownerSubmissionId: "sub_1",
          submissionIds: ["sub_1"],
        });
        stub.emitStream({
          kind: "generation_inputs",
          botId: bot.id,
          ownerSubmissionId: "sub_2",
          submissionIds: joined ? ["sub_2", "sub_3"] : ["sub_2"],
        });

        // The next Pi run may publish before the adapter has read the first answer entry.
        const partial = (text: string) =>
          stub.emitStream({
            kind: "partial",
            botId: bot.id,
            ownerSubmissionId: "sub_2",
            partId: "reply",
            attempt: 1,
            text,
          });
        partial("Next");
        stub.submissions[0]?.deferred.resolve({
          status: "done",
          answerId: "first",
          answerText: "First",
        });
        await expect
          .poll(() => service.getBot(bot.id)?.activeTurn?.parts)
          .toContainEqual({
            kind: "text",
            id: "reply",
            text: "Next",
          });
        const followUpId = service.getBot(bot.id)?.activeTurn?.turnId;
        expect(followUpId).toBeTruthy();
        expect(followUpId).not.toBe(first.turnId);
        partial("Next reply");
        expect(events.at(-1)).toMatchObject({
          kind: "part_delta",
          turnId: followUpId,
          offset: 4,
          delta: " reply",
        });

        const answer = { status: "done", answerId: "second", answerText: "Next reply" } as const;
        stub.submissions[2]?.deferred.resolve(answer);
        stub.submissions[1]?.deferred.resolve(answer);
        await expect(second).resolves.toMatchObject({ executed: true, turnId: followUpId });
        expect(
          service
            .getBot(bot.id)
            ?.items.flatMap((item) =>
              item.kind === "assistant_message" && item.turnId !== "opening"
                ? [botReplyText(item.parts)]
                : [],
            )
            .slice(-2),
        ).toEqual(["First", "Next reply"]);
        expect(events.filter(({ kind }) => kind === "turn_finished")).toMatchObject([
          { turnId: first.turnId, status: "done" },
          { turnId: followUpId, status: "done" },
        ]);
      } finally {
        for (const submission of stub.submissions) {
          submission.deferred.resolve({ status: "unanswered", reason: "aborted" });
        }
        await second?.catch(() => undefined);
        await service.close();
        sqlite.close();
      }
    },
  );
});
