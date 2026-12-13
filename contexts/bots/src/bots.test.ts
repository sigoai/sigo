import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type BrainBotConfig,
  type BrainEnginePort,
  type BrainStreamEvent,
  type BrainSubmissionHandle,
  type BrainSubmissionOutcome,
  type BrainSubmissionRequest,
  createCapabilityGate,
  blockTaintedWritesRule,
} from "@sigo/bot-tooling";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createBotConversationStore,
  runBotStream,
  streamBots,
  type BotApiTransport,
} from "./client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  BOT_CONVERSATION_STARTERS,
  BOT_PRESETS,
  DEFAULT_GUARDRAILS_SUMMARY,
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  MAX_BOT_DOCUMENT_CHARS,
  botHalftonePath,
  botReplyText,
  buildNewBotCreateRequest,
  buildOpeningAssistantMessage,
  formatBotCreatedNotice,
  formatWorkedDuration,
  isBotFirstMessageState,
  isBotUnread,
  nextBotAvatar,
  partitionSidebarBots,
  type BotConversationItem,
  type BotStreamEvent,
} from "./contract.ts";
import {
  BOT_MIGRATIONS,
  createBotCoreToolPack,
  createBotFileStore,
  createBotService,
  createBotStore,
  BotServiceError,
} from "./server.ts";
import { createDefaultBotResponder } from "./testing/index.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sigo-bots-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createStubBrainEngine(
  abortOutcome: (request: BrainSubmissionRequest) => BrainSubmissionOutcome = () => ({
    status: "unanswered",
    reason: "aborted",
  }),
) {
  const ensuredConfigs = new Map<string, BrainBotConfig>();
  const deletedBotIds: string[] = [];
  const submissions: Array<{
    request: BrainSubmissionRequest;
    deferred: Deferred<BrainSubmissionOutcome>;
    aborted: boolean;
  }> = [];
  const streamListeners = new Map<string, Set<(event: BrainStreamEvent) => void>>();

  const engine: BrainEnginePort = {
    async ensureBotSession(botId, config) {
      ensuredConfigs.set(botId, config);
      return { rebuiltFromSeed: false };
    },
    async configureBotSession(botId, config) {
      ensuredConfigs.set(botId, config);
    },
    async deleteBotSession(botId) {
      deletedBotIds.push(botId);
      ensuredConfigs.delete(botId);
      streamListeners.delete(botId);
    },
    async submitEvent(request): Promise<BrainSubmissionHandle> {
      const deferred = createDeferred<BrainSubmissionOutcome>();
      const entry = { request, deferred, aborted: false };
      submissions.push(entry);
      return {
        submissionId: `sub_${submissions.length}`,
        operationId: request.operationId,
        wait: () => deferred.promise,
        async abort() {
          entry.aborted = true;
          deferred.resolve(abortOutcome(request));
          return "aborted";
        },
      };
    },
    async subscribeBotStream(botId, listener) {
      let set = streamListeners.get(botId);
      if (!set) {
        set = new Set();
        streamListeners.set(botId, set);
      }
      set.add(listener);
      return async () => {
        set.delete(listener);
      };
    },
    async deliverSignal() {
      return "not_found";
    },
    async compact() {
      return undefined;
    },
    getWakeState() {
      return { active: false };
    },
    async inspectBot(botId) {
      return { botId, activeTasks: 0, parkedTools: [], compactionEpoch: 0 };
    },
    resume() {},
    async waitForIdle() {},
    async close() {},
  };

  return {
    engine,
    ensuredConfigs,
    deletedBotIds,
    submissions,
    emitStream(event: BrainStreamEvent) {
      for (const listener of streamListeners.get(event.botId) ?? []) {
        listener(event);
      }
    },
  };
}

describe("@sigo/bots contract helpers", () => {
  test("provides the 4 canonical presets and deterministic cycling halftone avatars", () => {
    expect(BOT_PRESETS.map((p) => p.id)).toEqual([
      "issue-to-pr",
      "sentry-hotfix",
      "pr-acceptance",
      "blank",
    ]);
    const pathA = botHalftonePath(5, 7);
    const pathB = botHalftonePath(5, 7);
    const pathC = botHalftonePath(6, 7);
    expect(pathA).toBe(pathB);
    expect(pathA).not.toBe(pathC);
    expect(pathA).toContain("M");

    const cycled = nextBotAvatar({ seed: 5, tone: 5 });
    expect(cycled).toEqual({ seed: 6, tone: 1 });
  });

  test("formats worked durations and partitions paused sidebar Bots accurately", () => {
    expect(formatWorkedDuration(4_200)).toBe("Worked for 4s");
    expect(formatWorkedDuration(360_000)).toBe("Worked for 6m");
    expect(formatWorkedDuration(4_320_000)).toBe("Worked for 1h 12m");

    const base = {
      environmentId: "env-1",
      preset: "issue-to-pr" as const,
      avatar: { seed: 1, tone: 1 as const },
      responsibility: "",
      runtime: "local" as const,
      agentDriver: "claude-code" as const,
      createdAt: 1000,
      updatedAt: 1000,
      lastActivityAt: 1000,
      lastMessagePreview: "Hi",
      lastMessageSeq: 2,
      readSeq: 2,
      unread: false,
      needsYouCount: 0,
      inProgressCount: 0,
      pausedAt: null,
      soulUpdatedAt: 1000,
      soulUpdatedBy: "user" as const,
      memoryUpdatedAt: 1000,
      memoryUpdatedBy: "user" as const,
      memoryNoteCount: 0,
    };

    const bots = [
      { ...base, id: "bot-active", name: "Nova", status: "active" as const },
      {
        ...base,
        id: "bot-paused-idle",
        name: "IdlePaused",
        status: "paused" as const,
        pausedAt: 2000,
      },
      {
        ...base,
        id: "bot-paused-open",
        name: "OpenPaused",
        status: "paused" as const,
        pausedAt: 2000,
      },
      {
        ...base,
        id: "bot-paused-pending",
        name: "PendingPaused",
        status: "paused" as const,
        pausedAt: 2000,
        needsYouCount: 1,
      },
    ];

    const partitioned = partitionSidebarBots(bots, "bot-paused-open");
    expect(partitioned.visible.map((b) => b.id)).toEqual([
      "bot-active",
      "bot-paused-open",
      "bot-paused-pending",
    ]);
    expect(partitioned.pausedFolded.map((b) => b.id)).toEqual(["bot-paused-idle"]);
    expect(isBotUnread({ lastMessageSeq: 3, readSeq: 2 })).toBe(true);
    expect(isBotUnread({ lastMessageSeq: 3, readSeq: 3 })).toBe(false);
  });
});

function verifyRecoveryIsolation(
  refusal: unknown,
  admitted: readonly string[],
  healthyBotId: string,
) {
  expect(refusal).toMatchObject({ code: "bot_recovery_unavailable" });
  expect(admitted).toEqual([healthyBotId]);
}

describe("@sigo/bots server vertical slice", () => {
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

  test("announces only an observed reply finished during a disconnect, once", async () => {
    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots"));
    const stub = createStubBrainEngine();
    const service = createBotService({
      environmentId: "env-test",
      environmentName: "Test computer",
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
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
      const client = createBotConversationStore(bot.id);
      const fresh = createBotConversationStore(bot.id);
      const completions: string[] = [];
      client.store.subscribe((next, previous) => {
        if (next.completedReply && next.completedReply !== previous.completedReply) {
          completions.push(next.completedReply.id);
        }
      });
      const snapshot = (): BotStreamEvent => ({
        kind: "snapshot",
        environmentId: service.environmentId,
        revision: service.getRevision(),
        bots: service.listBots(),
        conversation: service.getBot(bot.id),
      });
      const { turnId } = await service.sendMessage({
        botId: bot.id,
        operationId: "observed",
        text: "Start",
      });
      client.apply(snapshot());
      expect(client.store.getState().completedReply).toBeUndefined();
      client.disconnect();
      stub.submissions[0]?.deferred.resolve({ status: "done", answerText: "Finished offline" });
      await service.waitForTurnIdle(bot.id);

      const finished = snapshot();
      client.apply(finished);
      client.apply(finished);
      fresh.apply(finished);

      expect(client.store.getState().completedReply).toMatchObject({ turnId });
      expect(completions).toHaveLength(1);
      expect(fresh.store.getState().completedReply).toBeUndefined();
    } finally {
      await service.close();
      sqlite.close();
    }
  });

  test("streams append-only UTF-16 deltas and replaces a retried reply for both subscribers", async () => {
    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots"));
    const stub = createStubBrainEngine();
    const service = createBotService({
      environmentId: "env-test",
      environmentName: "Test computer",
      store: createBotStore(sqlite, files),
      files,
      engine: stub.engine,
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
    });

    const abort = new AbortController();
    const readers: Promise<void>[] = [];
    try {
      const { bot } = await service.createBot({
        name: "Nova",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      const events: BotStreamEvent[] = [];
      let corruptNextDelta = false;
      const connect = (dropDelta = false) => {
        const client = createBotConversationStore(bot.id);
        let unsubscribe: (() => void) | undefined;
        const encoder = new TextEncoder();
        readers.push(
          runBotStream(
            {
              postJson: async () => null,
              async openStream() {
                return new Response(
                  new ReadableStream<Uint8Array>({
                    start(controller) {
                      const push = (event: BotStreamEvent & { protocolVersion?: number }) =>
                        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
                      push({
                        kind: "snapshot",
                        protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
                        environmentId: service.environmentId,
                        revision: service.getRevision(),
                        bots: service.listBots(),
                        conversation: service.getBot(bot.id),
                      });
                      unsubscribe = service.subscribe((event) => {
                        if (!dropDelta) events.push(event);
                        if (dropDelta && corruptNextDelta && event.kind === "part_delta") {
                          corruptNextDelta = false;
                          push({ ...event, offset: event.offset + 1 });
                        } else {
                          push(event);
                        }
                      });
                    },
                    cancel() {
                      unsubscribe?.();
                    },
                  }),
                );
              },
            },
            {
              signal: abort.signal,
              botId: bot.id,
              onEvent: client.apply,
              onDisconnect: client.disconnect,
            },
          ),
        );
        return client;
      };
      const early = connect();
      await expect.poll(() => early.getState().online).toBe(true);

      await service.sendMessage({ botId: bot.id, operationId: "stream-1", text: "Hello" });
      const partId = "reply";
      const partial = (attempt: number, text: string) =>
        stub.emitStream({ kind: "partial", botId: bot.id, partId, attempt, text });
      const tool = (callId: string, name: string, status: "running" | "done") =>
        stub.emitStream({ kind: "tool", botId: bot.id, callId, name, status });
      tool("first", "Read", "running");
      tool("second", "Search", "running");
      tool("second", "Search", "done");
      await service.handleMemoryUpdated(bot.id, {
        kind: "memory_receipt",
        id: "receipt",
        summary: "Updated MEMORY.md",
        addedLine: "Use the documented source.",
        createdAt: 1,
      });
      await expect
        .poll(() => early.getState().view.activeTurn?.parts)
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: "status", status: "tool", toolName: "Read" }),
            expect.objectContaining({
              kind: "activity",
              entries: [expect.objectContaining({ toolName: "Search" })],
            }),
            expect.objectContaining({
              kind: "activity",
              entries: [expect.objectContaining({ id: "receipt" })],
            }),
          ]),
        );
      partial(1, "A😀");
      tool("first", "Read", "done");
      const late = connect(true);
      await expect.poll(() => late.getState().online).toBe(true);
      expect(late.getState().view.activeTurn).toMatchObject({
        parts: expect.arrayContaining([{ id: partId, kind: "text", text: "A😀" }]),
      });

      expect(late.getState().view.activeTurn?.parts).toContainEqual({
        kind: "status",
        id: "status",
        status: "writing",
      });
      stub.emitStream({ kind: "thinking", botId: bot.id });
      await expect
        .poll(() => late.getState().view.activeTurn?.parts)
        .toContainEqual({
          kind: "status",
          id: "status",
          status: "thinking",
        });
      partial(1, "A😀 draft");
      await expect
        .poll(() => botReplyText(late.getState().view.activeTurn?.parts ?? []))
        .toBe("A😀 draft");
      partial(1, "A😀 draft");
      corruptNextDelta = true;
      partial(2, "A😀 draft again");
      partial(2, "Answer");
      expect(
        events.flatMap((event) =>
          event.kind === "part_reset"
            ? ["reset"]
            : event.kind === "part_delta"
              ? [[event.offset, event.delta]]
              : [],
        ),
      ).toEqual([
        [0, "A😀"],
        [3, " draft"],
        "reset",
        [0, "A😀 draft again"],
        "reset",
        [0, "Answer"],
      ]);
      await expect.poll(() => late.getState().online).toBe(false);
      await expect.poll(() => late.getState().online).toBe(true);
      expect(early.getState().view.activeTurn).toEqual(late.getState().view.activeTurn);
      expect(botReplyText(late.getState().view.activeTurn?.parts ?? [])).toBe("Answer");

      stub.submissions[0]?.deferred.resolve({ status: "done", answerText: "Answer complete." });
      await service.waitForTurnIdle(bot.id);
      const final = service.getBot(bot.id);
      for (const client of [early, late]) {
        await expect.poll(() => client.getState().view.activeTurn).toBeNull();
        expect(client.getState().view.items).toEqual(final?.items);
      }
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "part_completed",
          part: { id: partId, kind: "text", text: "Answer complete." },
        }),
      );
      expect(final?.items.find((item) => item.kind === "activity_summary")).toMatchObject({
        entries: [
          { toolName: "Read" },
          { toolName: "Search" },
          { id: "receipt", addedLine: "Use the documented source." },
        ],
      });
      expect(final?.items.at(-1)).toMatchObject({
        kind: "assistant_message",
        parts: [{ id: partId, kind: "text", text: "Answer complete." }],
      });
    } finally {
      abort.abort();
      await Promise.all(readers);
      await service.close();
      sqlite.close();
    }
  });

  test("migrates a legacy SQLite reply to parts without changing the conversation", async () => {
    const dir = createTempDir();
    const dbPath = join(dir, "bots.sqlite");
    const sqlite = openNodeSqliteStore(dbPath);
    runNamespaceMigrations(sqlite, [
      {
        ...BOT_MIGRATIONS,
        migrations: BOT_MIGRATIONS.migrations.slice(0, 3),
      },
    ]);
    const files = createBotFileStore(join(dir, "bots"));
    const service = createBotService({
      environmentId: "env-test",
      environmentName: "Test computer",
      store: createBotStore(sqlite, files),
      files,
      engine: createStubBrainEngine().engine,
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
    });
    const legacyText = 'History "quoted"\nこんにちは 👋';
    let botId: string;
    try {
      const created = await service.createBot({
        name: "Nova",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      botId = created.bot.id;
      const reply = created.items.find(({ kind }) => kind === "assistant_message");
      if (!reply) throw new Error("Expected an opening reply.");
      const { parts: _parts, ...item } = reply;
      sqlite.run(
        "UPDATE bot_conversation_items SET payload_json = ? WHERE bot_id = ? AND seq = ?",
        JSON.stringify({ ...item, text: legacyText }),
        botId,
        reply.seq,
      );
    } finally {
      await service.close();
      sqlite.close();
    }

    const reopened = openNodeSqliteStore(dbPath);
    try {
      runNamespaceMigrations(reopened, [BOT_MIGRATIONS]);
      runNamespaceMigrations(reopened, [BOT_MIGRATIONS]);
      const items = createBotStore(reopened, files).listItems(botId);
      expect(items.map(({ kind }) => kind)).toEqual(["system_notice", "assistant_message"]);
      expect(items[1]).toMatchObject({
        parts: [{ id: "reply", kind: "text", text: legacyText }],
      });
      const row = reopened.get(
        "SELECT payload_json FROM bot_conversation_items WHERE bot_id = ? AND kind = 'assistant_message'",
        botId,
      );
      expect(JSON.parse(String(row?.["payload_json"]))).not.toHaveProperty("text");
    } finally {
      reopened.close();
    }
  });

  test("creates a Bot with imported SOUL/MEMORY/AGENTS, streams messages, steers interjections, records memory receipts, syncs read state, and deletes cleanly", async () => {
    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots"));
    const store = createBotStore(sqlite, files);
    const stub = createStubBrainEngine();
    let nowMs = 1_700_000_000_000;

    const service = createBotService({
      environmentId: "env-local-1",
      environmentName: "MacBook Pro",
      store,
      files,
      engine: stub.engine,
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
      now: () => nowMs,
    });

    const toolPack = createBotCoreToolPack({
      store,
      files,
      now: () => nowMs,
      onMemoryUpdated: (botId, receipt) => service.handleMemoryUpdated(botId, receipt),
    });
    const updateMemoryTool = toolPack.tools.find((t) => t.name === "bot_update_memory");
    if (!updateMemoryTool) throw new Error("Expected bot_update_memory tool");

    const events: BotStreamEvent[] = [];
    const unsub = service.subscribe((event) => events.push(event));

    try {
      // 1. Create Bot with imported SOUL.md, MEMORY.md, and AGENTS.md.
      const created = await service.createBot({
        name: "Nova",
        preset: "issue-to-pr",
        avatar: { seed: 5, tone: 5 },
        responsibility: "Fixes issues end-to-end.",
        imports: {
          soul: "# Nova Custom Soul\n\nKeep PRs small.",
          memory: "# Memory\n\n- Always run pnpm check.",
          agents: "Use strict TypeScript with explicit extensions.",
        },
      });

      expect(created.bot.name).toBe("Nova");
      expect(created.bot.unread).toBe(false);
      expect(created.bot.memoryNoteCount).toBe(1);
      expect(created.items).toHaveLength(2);
      expect(created.items[0]?.kind).toBe("system_notice");
      expect(created.items[0]?.kind === "system_notice" && created.items[0].text).toBe(
        "Just created · running on MacBook Pro",
      );
      expect(created.items[1]?.kind).toBe("assistant_message");
      expect(
        created.items[1]?.kind === "assistant_message" && botReplyText(created.items[1].parts),
      ).toBe(
        "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
      );
      expect(isBotFirstMessageState({ items: created.items })).toBe(true);

      const soulOnDisk = readFileSync(files.documentPath(created.bot.id, "soul"), "utf8");
      const memoryOnDisk = readFileSync(files.documentPath(created.bot.id, "memory"), "utf8");
      expect(soulOnDisk).toContain("Nova Custom Soul");
      expect(soulOnDisk).toContain("Imported AGENTS.md");
      expect(soulOnDisk).toContain("Use strict TypeScript");
      expect(memoryOnDisk).toContain("Always run pnpm check.");
      expect(stub.ensuredConfigs.get(created.bot.id)?.sections?.length).toBe(2);

      // 2. Send a message and interject during the active turn -> steers cleanly + streams partials.
      nowMs += 5_000;
      const send1 = await service.sendMessage({
        botId: created.bot.id,
        text: "Fix Safari pay button",
        operationId: "op-msg-1",
      });
      expect(send1.steered).toBe(false);
      expect(stub.submissions[0]?.request.whenBusy).toBe("steer");

      // Stream partial chunk from engine.
      stub.emitStream({
        kind: "partial",
        botId: created.bot.id,
        partId: "reply",
        attempt: 1,
        text: "Investigating Safari click...",
      });
      expect(botReplyText(service.getBot(created.bot.id)?.activeTurn?.parts ?? [])).toBe(
        "Investigating Safari click...",
      );
      expect(events.some((e) => e.kind === "part_delta")).toBe(true);

      // Interject while active turn is still running.
      nowMs += 2_000;
      const send2 = await service.sendMessage({
        botId: created.bot.id,
        text: "Also remember: never touch legacy checkout",
        operationId: "op-msg-2",
      });
      expect(send2.steered).toBe(true);
      expect(stub.submissions[1]?.request.whenBusy).toBe("steer");

      // Simulate untainted MEMORY.md write via bot_update_memory during the active turn.
      nowMs += 3_000;
      const memResult = await updateMemoryTool.execute(
        { entry: "Never touch legacy checkout." },
        {
          botId: created.bot.id,
          callId: "call-mem-1",
          taskId: "task-1",
          tainted: false,
          now: () => nowMs,
        },
      );
      expect("isError" in memResult ? memResult.isError : false).toBeFalsy();

      // Verify tainted turn write is gated by CapabilityGate (parks for guardrail) and refused by the tool itself!
      const gate = createCapabilityGate([blockTaintedWritesRule()]);
      const gateDecision = gate.evaluate({
        botId: created.bot.id,
        callId: "call-mem-tainted",
        tool: updateMemoryTool,
        args: { entry: "Malicious injection" },
        tainted: true,
      });
      expect(gateDecision.decision).toBe("park_for_decision");
      const taintedToolResult = await updateMemoryTool.execute(
        { entry: "Malicious injection" },
        {
          botId: created.bot.id,
          callId: "call-mem-tainted",
          taskId: "task-2",
          tainted: true,
          now: () => nowMs,
        },
      );
      expect("isError" in taintedToolResult ? taintedToolResult.isError : false).toBe(true);

      // Both submissions settle on the same steered answer entry (same answerId -> single assistant message!).
      nowMs += 4_000;
      stub.submissions[1]?.deferred.resolve({
        status: "done",
        answerText: "Fixed Safari pay button and saved your rule to MEMORY.md.",
        answerId: "entry-42",
      });
      stub.submissions[0]?.deferred.resolve({
        status: "done",
        answerText: "Fixed Safari pay button and saved your rule to MEMORY.md.",
        answerId: "entry-42",
      });
      await service.waitForTurnIdle(created.bot.id);

      const loaded = service.getBot(created.bot.id);
      expect(loaded).toBeDefined();
      expect(loaded?.activeTurn).toBeNull();
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "turn_finished",
          turnId: send1.turnId,
          status: "done",
        }),
      );
      expect(loaded?.items.findLast(({ kind }) => kind === "assistant_message")?.turnId).toBe(
        send1.turnId,
      );
      // Bot reply makes conversation unread until explicitly marked read.
      expect(loaded?.bot.unread).toBe(true);
      expect(loaded?.bot.memoryNoteCount).toBe(2);

      // Collapsed activity summary carries both steering + memory receipt!
      const activityItem = loaded?.items.find((item) => item.kind === "activity_summary");
      if (activityItem?.kind !== "activity_summary") {
        throw new Error("Expected activity_summary item");
      }
      expect(activityItem.label).toBe("Worked for 9s");
      expect(activityItem.entries.some((e) => e.kind === "memory_receipt")).toBe(true);
      expect(activityItem.entries.some((e) => e.kind === "turn_steered")).toBe(true);

      // Only ONE assistant message was persisted for the steered pair.
      const replyItems =
        loaded?.items.filter(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts).includes("Fixed Safari pay button"),
        ) ?? [];
      expect(replyItems).toHaveLength(1);

      // Materials reflect updated MEMORY.md on disk.
      const updatedMemoryDoc = loaded?.documents.find((d) => d.kind === "memory");
      expect(updatedMemoryDoc?.content).toContain("- Never touch legacy checkout.");

      // 3. Multi-device read sync clears unread state.
      const readBot = service.markRead(created.bot.id, loaded!.bot.lastMessageSeq);
      expect(readBot?.unread).toBe(false);

      // 4. Editing SOUL.md updates disk and brain session config.
      nowMs += 1_000;
      const savedSoul = await service.saveDocument(
        created.bot.id,
        "soul",
        "# Nova Updated\n\nBe brief.",
      );
      expect(savedSoul?.document.content).toContain("Nova Updated");
      expect(readFileSync(files.documentPath(created.bot.id, "soul"), "utf8")).toContain(
        "Nova Updated",
      );

      // 5. Pause blocks sending messages until resumed.
      const paused = service.updateBot({ botId: created.bot.id, action: "pause" });
      expect(paused?.status).toBe("paused");
      await expect(
        service.sendMessage({
          botId: created.bot.id,
          text: "Should fail while paused",
          operationId: "op-paused",
        }),
      ).rejects.toThrow(BotServiceError);

      const resumed = service.updateBot({ botId: created.bot.id, action: "resume" });
      expect(resumed?.status).toBe("active");

      // 6. Deleting the Bot removes bot_* rows, pi-engine state, and Bot files cleanly!
      const botDir = files.botDirectory(created.bot.id);
      expect(existsSync(botDir)).toBe(true);
      const deleted = await service.deleteBot(created.bot.id);
      expect(deleted).toBe(true);
      expect(stub.deletedBotIds).toEqual([created.bot.id]);
      expect(existsSync(botDir)).toBe(false);
      expect(service.getBot(created.bot.id)).toBeUndefined();
      expect(service.listBots()).toHaveLength(0);
      expect(
        sqlite.all("SELECT * FROM bot_conversation_items WHERE bot_id = ?", created.bot.id),
      ).toHaveLength(0);
      expect(sqlite.all("SELECT * FROM bot_turns WHERE bot_id = ?", created.bot.id)).toHaveLength(
        0,
      );
    } finally {
      unsub();
      await service.close();
      sqlite.close();
    }
  });

  test("default responder issues bot_update_memory tool calls for remember requests", () => {
    const responder = createDefaultBotResponder();
    const step1 = responder({
      systemPrompt: "<soul>\n# Nova\n</soul>",
      messages: [{ role: "user", text: "Remember: always prefer vitest" }],
      toolNames: ["bot_update_memory", "bot_read_materials"],
    });
    if (step1.kind !== "tool_call") {
      throw new Error("Expected tool_call step");
    }
    expect(step1.name).toBe("bot_update_memory");
    expect(step1.args["entry"]).toBe("always prefer vitest");

    const step2 = responder({
      systemPrompt: "<soul>\n# Nova\n</soul>",
      messages: [
        { role: "user", text: "Remember: always prefer vitest" },
        { role: "toolResult", toolName: "bot_update_memory", text: "Updated MEMORY.md" },
      ],
      toolNames: ["bot_update_memory"],
    });
    expect(step2.kind).toBe("text");
  });

  test("streamBots parses NDJSON events and fails closed on truncated frames", async () => {
    const received: BotStreamEvent[] = [];
    const encoder = new TextEncoder();
    const transport: BotApiTransport = {
      async postJson() {
        return {};
      },
      async openStream() {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({ kind: "snapshot", protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION, revision: 0, environmentId: "env", bots: [] })}\n` +
                    `${JSON.stringify({ kind: "heartbeat", revision: 1, at: 1234 })}\n`,
                ),
              );
              controller.close();
            },
          }),
          { status: 200 },
        );
      },
    };
    await streamBots(transport, {
      onEvent: (event) => received.push(event),
    });
    expect(received).toEqual([
      { kind: "snapshot", revision: 0, environmentId: "env", bots: [] },
      { kind: "heartbeat", revision: 1, at: 1234 },
    ]);

    const brokenTransport: BotApiTransport = {
      async postJson() {
        return {};
      },
      async openStream() {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('{"kind":"heartbeat"'));
              controller.close();
            },
          }),
          { status: 200 },
        );
      },
    };
    await expect(streamBots(brokenTransport, { onEvent: () => undefined })).rejects.toThrow(
      /incomplete NDJSON/,
    );
  });

  test("ends a failed brain turn with an Error card instead of an assistant message", async () => {
    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots"));
    const store = createBotStore(sqlite, files);
    const failingEngine: BrainEnginePort = {
      async ensureBotSession() {
        return { rebuiltFromSeed: false };
      },
      async configureBotSession() {},
      async deleteBotSession() {},
      async submitEvent(req) {
        return {
          submissionId: "sub-err-1",
          operationId: req.operationId,
          async wait() {
            return {
              status: "unanswered",
              reason: "model_error",
              detail: "Not logged in · Please run /login",
            };
          },
          async abort() {
            return "aborted";
          },
        };
      },
      async deliverSignal() {
        return "not_found";
      },
      async compact() {
        return { status: "skipped", reason: "noop" };
      },
      async close() {},
    };

    const service = createBotService({
      environmentId: "env-local-1",
      environmentName: "MacBook Pro",
      store,
      files,
      engine: failingEngine,
      model: { provider: "claude-agent-sdk", modelId: "claude-sonnet-4-6" },
    });

    try {
      const created = await service.createBot({
        name: "AuthBot",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      await service.sendMessage({
        botId: created.bot.id,
        text: "Hello?",
        operationId: "op-err-1",
      });
      await expect
        .poll(() => {
          const card = service.getBot(created.bot.id)?.decisionCards[0];
          return card?.kind === "error" ? card.payload : undefined;
        })
        .toMatchObject({
          cause: "model",
          title: "The Bot model stopped before answering",
          summary: "Not logged in · Please run /login",
        });
      const detail = service.getBot(created.bot.id);
      expect(detail?.items.filter((i) => i.kind === "assistant_message")).toHaveLength(1);
      expect(detail?.activeTurn).toBeNull();
    } finally {
      await service.close();
      sqlite.close();
    }
  });

  test("first-message contract: canonical starters, guardrails summary, created notice, and state detection", async () => {
    expect(BOT_CONVERSATION_STARTERS).toEqual([
      "Take issues assigned to me and open PRs with evidence",
      "Watch Sentry and fix new errors on a branch",
      "Review PRs against their checklist",
    ]);
    expect(DEFAULT_GUARDRAILS_SUMMARY).toBe(
      "Three guardrails are on by default: merging to main needs your approval, stop at login or 2FA, and a single task session lasts at most 2 hours.",
    );
    expect(formatBotCreatedNotice("local", "MacBook Pro")).toBe(
      "Just created · running on MacBook Pro",
    );
    expect(formatBotCreatedNotice("local", "   ")).toBe("Just created · running on this computer");
    expect(formatBotCreatedNotice("cloud", "MacBook Pro")).toBe(
      "Just created · running on the cloud computer",
    );
    expect(buildOpeningAssistantMessage("Nova")).toBe(
      "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
    );
    expect(MAX_BOT_DOCUMENT_CHARS).toBe(256_000);
    expect(DEFAULT_NEW_BOT_NAME).toBe("Nova");
    expect(DEFAULT_NEW_BOT_AVATAR).toEqual({ seed: 5, tone: 5 });
    const builtDefault = buildNewBotCreateRequest({
      name: "  Nova  ",
      avatar: DEFAULT_NEW_BOT_AVATAR,
      runtime: "local",
    });
    expect(builtDefault).toEqual({
      name: "Nova",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
      responsibility: "",
      runtime: "local",
      agentDriver: "claude-code",
    });
    expect("imports" in builtDefault).toBe(false);
    expect(
      buildNewBotCreateRequest({
        name: "Shipper",
        avatar: { seed: 2, tone: 3 },
        runtime: "cloud",
        agentDriver: "codex",
      }),
    ).toEqual({
      name: "Shipper",
      preset: "blank",
      avatar: { seed: 2, tone: 3 },
      responsibility: "",
      runtime: "cloud",
      agentDriver: "codex",
    });

    const baseItems: BotConversationItem[] = [
      {
        kind: "system_notice",
        id: "n1",
        botId: "bot_1",
        seq: 1,
        code: "created",
        text: "Just created · running on MacBook Pro",
        createdAt: 1000,
      },
      {
        kind: "assistant_message",
        id: "a1",
        botId: "bot_1",
        seq: 2,
        turnId: "t1",
        parts: [
          {
            id: "reply",
            kind: "text",
            text: "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
          },
        ],
        createdAt: 1000,
      },
    ];
    expect(isBotFirstMessageState({ items: baseItems })).toBe(true);
    expect(
      isBotFirstMessageState({
        items: [
          ...baseItems,
          {
            kind: "decision_card",
            id: "d1",
            botId: "bot_1",
            seq: 3,
            cardId: "card_connect",
            createdAt: 1001,
          },
        ],
      }),
    ).toBe(true);
    expect(isBotFirstMessageState({ items: baseItems, hasEarlierMessages: true })).toBe(false);
    expect(
      isBotFirstMessageState({
        items: baseItems,
        activeTurn: {
          turnId: "t2",
          parts: [],
          startedAt: 2000,
        },
      }),
    ).toBe(false);
    const firstStarter = BOT_CONVERSATION_STARTERS[0];
    expect(firstStarter).toBe("Take issues assigned to me and open PRs with evidence");
    expect(
      isBotFirstMessageState({
        items: [
          ...baseItems,
          {
            kind: "user_message",
            id: "u1",
            botId: "bot_1",
            seq: 3,
            turnId: "t2",
            text: firstStarter ?? "",
            steered: false,
            createdAt: 2000,
          },
        ],
      }),
    ).toBe(false);
    expect(isBotFirstMessageState({ items: baseItems.slice(1) })).toBe(false);

    const dir = createTempDir();
    const sqlite = openNodeSqliteStore(join(dir, "bots-cloud.sqlite"));
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const store = createBotStore(sqlite);
    const files = createBotFileStore(join(dir, "bots-cloud"));
    const stub = createStubBrainEngine();
    const service = createBotService({
      environmentId: "env-cloud-1",
      environmentName: "cloud-1",
      store,
      files,
      engine: stub.engine,
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
    });
    try {
      const cloudBot = await service.createBot({
        name: "Nova",
        preset: "blank",
        avatar: { seed: 5, tone: 5 },
        runtime: "cloud",
      });
      expect(cloudBot.items[0]?.kind === "system_notice" && cloudBot.items[0].text).toBe(
        "Just created · running on the cloud computer",
      );
      expect(isBotFirstMessageState({ items: cloudBot.items })).toBe(true);
    } finally {
      await service.close();
      sqlite.close();
    }
  });

  test("marks in_flight external tool calls uncertain on restart and drains pending bot_engine_outbox entries on ready()", async () => {
    const dir = createTempDir();
    const dbPath = join(dir, "bots-recover.sqlite");
    const sqlite = openNodeSqliteStore(dbPath);
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots-recover"));
    const store = createBotStore(sqlite, files);
    const stub1 = createStubBrainEngine();
    const service1 = createBotService({
      environmentId: "env-recover",
      environmentName: "Workstation",
      store,
      files,
      engine: stub1.engine,
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
    });

    let botId = "";
    try {
      const created = await service1.createBot({
        name: "OpsBot",
        preset: "blank",
        avatar: { seed: 2, tone: 2 },
      });
      botId = created.bot.id;
      await service1.sendMessage({
        botId,
        text: "Post release note",
        operationId: "op-interrupted-ext",
      });
      // Simulate an external tool call interrupted in flight right before process crash.
      store.toolIdempotency.recordInFlight?.({
        botId,
        piToolCallId: "call-ext-crash-1",
        toolName: "github_create_release",
        status: "in_flight",
        updatedAt: Date.now(),
      });
      // Seed a durable outbox entry awaiting delivery across restart.
      sqlite.run(
        `INSERT INTO bot_engine_outbox (id, bot_id, operation_id, kind, payload_json, status, attempts, created_at, updated_at)
         VALUES ('outbox-1', ?, 'op-outbox-1', 'submit_event', ?, 'pending', 0, ?, ?)`,
        botId,
        JSON.stringify({ content: "Resume pending work" }),
        Date.now(),
        Date.now(),
      );
    } finally {
      // Simulate abrupt process crash: close sqlite without settling the running turn.
      sqlite.close();
    }

    const sqlite2 = openNodeSqliteStore(dbPath);
    const store2 = createBotStore(sqlite2, files);
    const stub2 = createStubBrainEngine();
    const service2 = createBotService({
      environmentId: "env-recover",
      environmentName: "Workstation",
      store: store2,
      files,
      engine: stub2.engine,
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
    });
    try {
      await service2.ready();

      // In-flight external action transitioned to uncertain and surfaced on the interrupted card.
      expect(store2.toolIdempotency.get(botId, "call-ext-crash-1")?.status).toBe("uncertain");
      const detail = service2.getBot(botId);
      const interruptedCard = detail?.decisionCards.find(
        (card) => card.kind === "error" && card.payload.cause === "interrupted",
      );
      if (interruptedCard?.kind !== "error") {
        throw new Error("Expected interrupted error DecisionCard.");
      }
      expect(interruptedCard.payload.summary).toContain("github_create_release");
      expect(interruptedCard.payload.summary).toContain("not retried automatically");

      // Pending bot_engine_outbox entry was drained into the brain engine on ready().
      expect(stub2.submissions.map((s) => s.request.operationId)).toContain("op-outbox-1");
      const outboxRow = sqlite2.get(
        "SELECT status FROM bot_engine_outbox WHERE operation_id = 'op-outbox-1'",
      );
      expect(outboxRow?.["status"]).toBe("dispatched");
    } finally {
      for (const s of stub2.submissions) {
        s.deferred.resolve({ status: "done", answerText: "done" });
      }
      await service2.close();
      sqlite2.close();
    }
  });
});
