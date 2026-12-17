import { join } from "node:path";

import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { describe, expect, test } from "vitest";

import { createStubBrainEngine, createTempDir } from "./bots-test-helpers.ts";
import { createBotConversationStore, runBotStream } from "./client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botReplyText,
  type BotStreamEvent,
} from "./contract.ts";
import { BOT_MIGRATIONS, createBotFileStore, createBotService, createBotStore } from "./server.ts";

describe("@sigo/bots server turn lifecycle", () => {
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
        readers.push(
          runBotStream(
            createFakeRpcClient(
              () => ({}),
              () => {
                let stop = (): void => undefined;
                return new ReadableStream<{ eventJson: string }>({
                  start(controller) {
                    const push = (event: BotStreamEvent & { protocolVersion?: number }) =>
                      controller.enqueue({ eventJson: JSON.stringify(event) });
                    push({
                      kind: "snapshot",
                      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
                      environmentId: service.environmentId,
                      revision: service.getRevision(),
                      bots: service.listBots(),
                      conversation: service.getBot(bot.id),
                    });
                    const unsubscribe = service.subscribe((event) => {
                      if (!dropDelta) events.push(event);
                      if (dropDelta && corruptNextDelta && event.kind === "part_delta") {
                        corruptNextDelta = false;
                        push({ ...event, offset: event.offset + 1 });
                      } else {
                        push(event);
                      }
                    });
                    const end = () => {
                      stop();
                      controller.close();
                    };
                    stop = () => {
                      unsubscribe();
                      abort.signal.removeEventListener("abort", end);
                    };
                    abort.signal.addEventListener("abort", end);
                  },
                  cancel: () => stop(),
                });
              },
            ),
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

  test("drainForUpgrade lets active turns finish within the window and interrupts overdue work while preserving progress and uncertain external actions", async () => {
    const dir = createTempDir();
    const dbPath = join(dir, "bots-drain.sqlite");
    const sqlite = openNodeSqliteStore(dbPath);
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
    const files = createBotFileStore(join(dir, "bots-drain"));
    const store = createBotStore(sqlite, files);
    const stub = createStubBrainEngine();
    let liveReply = "Partial upgrade draft";
    const service = createBotService({
      environmentId: "env-drain",
      environmentName: "Workstation",
      store,
      files,
      engine: {
        ...stub.engine,
        readLiveReply: async () => liveReply,
      },
      model: { provider: "sigo-faux", modelId: "faux-brain-1" },
    });

    try {
      const created = await service.createBot({
        name: "DrainBot",
        preset: "blank",
        avatar: { seed: 3, tone: 1 },
      });
      const botId = created.bot.id;

      // 1. Active turn completes inside bounded drain window -> clean exit, zero interruptions.
      await service.sendMessage({ botId, text: "Quick task", operationId: "op-drain-fast" });
      const fastSub = stub.submissions.at(-1)!;
      setTimeout(() => {
        fastSub.deferred.resolve({ status: "done", answerText: "Finished in time" });
      }, 20);
      const fastDrain = await service.drainForUpgrade(1_000);
      expect(fastDrain).toEqual({
        completedCleanly: true,
        interruptedTurns: 0,
        uncertainActionCount: 0,
      });

      // 2. Active turn exceeds bounded drain deadline -> partial reply saved, turn interrupted, external action marked uncertain.
      await service.sendMessage({ botId, text: "Slow deploy", operationId: "op-drain-slow" });
      store.toolIdempotency.recordInFlight?.({
        botId,
        piToolCallId: "call-ext-drain-1",
        toolName: "slack_post_message",
        status: "in_flight",
        updatedAt: Date.now(),
      });
      liveReply = "Prepared release summary before restart";
      const timedOutDrain = await service.drainForUpgrade(40);
      expect(timedOutDrain).toEqual({
        completedCleanly: false,
        interruptedTurns: 1,
        uncertainActionCount: 1,
      });

      expect(store.listRunningTurns()).toEqual([]);
      expect(store.toolIdempotency.get(botId, "call-ext-drain-1")?.status).toBe("uncertain");
      const detail = service.getBot(botId);
      expect(
        detail?.items.some(
          (item) =>
            item.kind === "assistant_message" &&
            item.parts.some(
              (part) =>
                part.kind === "text" &&
                part.text.includes("Prepared release summary before restart"),
            ),
        ),
      ).toBe(true);
      const interruptedCard = detail?.decisionCards.find(
        (card) => card.kind === "error" && card.payload.cause === "interrupted",
      );
      if (interruptedCard?.kind !== "error") {
        throw new Error("Expected interrupted DecisionCard after drain deadline.");
      }
      expect(interruptedCard.payload.summary).toContain("slack_post_message");
      expect(interruptedCard.payload.summary).toContain("not retried automatically");
    } finally {
      for (const s of stub.submissions) {
        s.deferred.resolve({ status: "aborted", answerText: "" });
      }
      await service.close();
      sqlite.close();
    }
  });
});
