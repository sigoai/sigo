import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type BotNormalizedMessage,
  type BotRecoverySeed,
  type BotRecoverySeedPort,
  type BotToolResult,
  type BrainStreamEvent,
  type CompactionMirrorPort,
  type CompactionMirrorRecord,
  createBotToolPackRegistry,
  createCapabilityGate,
  createEngineOutboxDispatcher,
  createEngineOutboxMigrationSet,
  createEngineOutboxStore,
  defineBotTool,
  defineBotToolPack,
  type ToolIdempotencyPort,
  type ToolIdempotencyRecord,
} from "@sigo/bot-tooling";
import {
  computeIntentHash,
  createDecisionCardMigrationSet,
  createDecisionCardStore,
  createDecisionKindRegistry,
  defineDecisionKind,
} from "@sigo/decision-protocol";
import {
  type NamespaceMigrationSet,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type SqliteStore,
} from "@sigo/sqlite-store";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { createPiBrainAdapter, type PiBrainAdapterOptions } from "./index.ts";
import { createFauxBrainProvider, createFauxProviderRegistry } from "./testing/index.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sigo-pi-brain-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Minimal domain store in `bots.sqlite` exercising the exact dual-SQLite boundary:
 * bots.sqlite owns messages, decision cards, outbox, tool idempotency, and compaction mirror;
 * pi-engine.sqlite owns only disposable Pi execution state.
 */
function openBotsDomainStore(dbPath: string) {
  const sqlite = openNodeSqliteStore(dbPath);
  const decisionMig = createDecisionCardMigrationSet({
    namespace: "bots-decisions",
    prefix: "botd_",
    version: 1,
  });
  const outboxMig = createEngineOutboxMigrationSet({
    namespace: "bots-outbox",
    prefix: "boto_",
    version: 1,
  });
  const domainMig: NamespaceMigrationSet = {
    namespace: "bots-domain",
    prefix: "bot_",
    migrations: [
      {
        version: 1,
        name: "create_domain_tables",
        sql: `
          CREATE TABLE bot_tool_idempotency (
            bot_id TEXT NOT NULL,
            pi_tool_call_id TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            status TEXT NOT NULL,
            result_json TEXT,
            task_id TEXT,
            signal_key TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (bot_id, pi_tool_call_id)
          );
          CREATE TABLE bot_compaction_mirror (
            bot_id TEXT PRIMARY KEY,
            compaction_epoch INTEGER NOT NULL,
            summary TEXT NOT NULL,
            constraints_json TEXT NOT NULL,
            compacted_through_seq INTEGER,
            updated_at INTEGER NOT NULL
          );
          CREATE TABLE bot_messages (
            bot_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            role TEXT NOT NULL,
            text TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (bot_id, seq)
          );
        `,
      },
    ],
  };

  runNamespaceMigrations(sqlite, [domainMig, decisionMig, outboxMig]);

  const kindRegistry = createDecisionKindRegistry();
  kindRegistry.register(
    defineDecisionKind({
      kind: "guardrail",
      payloadSchema: z.object({ action: z.string() }),
      answerSchema: z.object({ approved: z.boolean(), note: z.string().optional() }),
    }),
  );

  const cards = createDecisionCardStore({
    store: sqlite,
    tablePrefix: "botd_",
    registry: kindRegistry,
  });
  const outbox = createEngineOutboxStore({ store: sqlite, tablePrefix: "boto_" });

  const idempotency: ToolIdempotencyPort = {
    get(botId: string, piToolCallId: string): ToolIdempotencyRecord | undefined {
      const row = sqlite.get(
        "SELECT * FROM bot_tool_idempotency WHERE bot_id = ? AND pi_tool_call_id = ?",
        botId,
        piToolCallId,
      );
      if (!row) return undefined;
      const resultJson = typeof row["result_json"] === "string" ? row["result_json"] : null;
      return {
        botId: String(row["bot_id"]),
        piToolCallId: String(row["pi_tool_call_id"]),
        toolName: String(row["tool_name"]),
        status:
          row["status"] === "parked" ||
          row["status"] === "in_flight" ||
          row["status"] === "uncertain"
            ? row["status"]
            : "committed",
        ...(resultJson !== null && { result: JSON.parse(resultJson) as BotToolResult }),
        ...(typeof row["task_id"] === "string" && { taskId: row["task_id"] }),
        ...(typeof row["signal_key"] === "string" && { signalKey: row["signal_key"] }),
        updatedAt: Number(row["updated_at"]),
      };
    },
    recordInFlight(record: ToolIdempotencyRecord): void {
      sqlite.run(
        `INSERT INTO bot_tool_idempotency (bot_id, pi_tool_call_id, tool_name, status, result_json, task_id, signal_key, updated_at)
         VALUES (?, ?, ?, 'in_flight', NULL, ?, ?, ?)
         ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
           status = 'in_flight',
           task_id = COALESCE(excluded.task_id, bot_tool_idempotency.task_id),
           signal_key = COALESCE(excluded.signal_key, bot_tool_idempotency.signal_key),
           updated_at = excluded.updated_at`,
        record.botId,
        record.piToolCallId,
        record.toolName,
        record.taskId ?? null,
        record.signalKey ?? null,
        record.updatedAt,
      );
    },
    recordCommitted(record: ToolIdempotencyRecord): void {
      sqlite.run(
        `INSERT INTO bot_tool_idempotency (bot_id, pi_tool_call_id, tool_name, status, result_json, task_id, signal_key, updated_at)
         VALUES (?, ?, ?, 'committed', ?, ?, ?, ?)
         ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
           status = 'committed',
           result_json = excluded.result_json,
           task_id = COALESCE(excluded.task_id, bot_tool_idempotency.task_id),
           signal_key = COALESCE(excluded.signal_key, bot_tool_idempotency.signal_key),
           updated_at = excluded.updated_at`,
        record.botId,
        record.piToolCallId,
        record.toolName,
        record.result ? JSON.stringify(record.result) : null,
        record.taskId ?? null,
        record.signalKey ?? null,
        record.updatedAt,
      );
    },
    recordParked(record: ToolIdempotencyRecord): void {
      sqlite.run(
        `INSERT INTO bot_tool_idempotency (bot_id, pi_tool_call_id, tool_name, status, result_json, task_id, signal_key, updated_at)
         VALUES (?, ?, ?, 'parked', NULL, ?, ?, ?)
         ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
           status = 'parked',
           task_id = excluded.task_id,
           signal_key = excluded.signal_key,
           updated_at = excluded.updated_at`,
        record.botId,
        record.piToolCallId,
        record.toolName,
        record.taskId ?? null,
        record.signalKey ?? null,
        record.updatedAt,
      );
    },
  };

  const compactionMirror: CompactionMirrorPort = {
    getLatest(botId: string): CompactionMirrorRecord | undefined {
      const row = sqlite.get("SELECT * FROM bot_compaction_mirror WHERE bot_id = ?", botId);
      if (!row) return undefined;
      return {
        botId: String(row["bot_id"]),
        compactionEpoch: Number(row["compaction_epoch"]),
        summary: String(row["summary"]),
        constraints: JSON.parse(
          String(row["constraints_json"]),
        ) as CompactionMirrorRecord["constraints"],
        ...(typeof row["compacted_through_seq"] === "number" && {
          compactedThroughSeq: row["compacted_through_seq"],
        }),
        updatedAt: Number(row["updated_at"]),
      };
    },
    save(record: CompactionMirrorRecord): void {
      sqlite.run(
        `INSERT INTO bot_compaction_mirror (bot_id, compaction_epoch, summary, constraints_json, compacted_through_seq, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (bot_id) DO UPDATE SET
           compaction_epoch = excluded.compaction_epoch,
           summary = excluded.summary,
           constraints_json = excluded.constraints_json,
           compacted_through_seq = excluded.compacted_through_seq,
           updated_at = excluded.updated_at`,
        record.botId,
        record.compactionEpoch,
        record.summary,
        JSON.stringify(record.constraints),
        record.compactedThroughSeq ?? null,
        record.updatedAt,
      );
    },
  };

  const souls = new Map<string, string>();
  const memories = new Map<string, string>();

  function appendMessage(botId: string, role: "user" | "assistant", text: string): number {
    const row = sqlite.get(
      "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM bot_messages WHERE bot_id = ?",
      botId,
    );
    const nextSeq = Number(row?.["max_seq"] ?? 0) + 1;
    sqlite.run(
      "INSERT INTO bot_messages (bot_id, seq, role, text, created_at) VALUES (?, ?, ?, ?, ?)",
      botId,
      nextSeq,
      role,
      text,
      Date.now(),
    );
    return nextSeq;
  }

  const recoverySeed: BotRecoverySeedPort = {
    loadSeed(botId: string): BotRecoverySeed | undefined {
      const mirror = compactionMirror.getLatest(botId);
      const afterSeq = mirror?.compactedThroughSeq ?? 0;
      const rows = sqlite.all(
        "SELECT seq, role, text, created_at FROM bot_messages WHERE bot_id = ? AND seq > ? ORDER BY seq ASC",
        botId,
        afterSeq,
      );
      const recentMessages: BotNormalizedMessage[] = rows.map((row) => ({
        seq: Number(row["seq"]),
        role: row["role"] === "assistant" ? "assistant" : "user",
        text: String(row["text"]),
        createdAt: Number(row["created_at"]),
      }));
      const soul = souls.get(botId);
      const memory = memories.get(botId);
      if (!mirror && recentMessages.length === 0 && !soul && !memory) return undefined;
      return {
        botId,
        ...(soul !== undefined && { soul }),
        ...(memory !== undefined && { memory }),
        ...(mirror !== undefined && { compactionMirror: mirror }),
        recentMessages,
      };
    },
  };

  return {
    sqlite,
    cards,
    outbox,
    idempotency,
    compactionMirror,
    recoverySeed,
    souls,
    memories,
    appendMessage,
  };
}

function closeQuietly(sqlite: SqliteStore): void {
  sqlite.close();
}

describe("@sigo/pi-brain-adapter dual-SQLite tracer bullet", () => {
  test("dispatches bots.sqlite outbox idempotently into isolated pi-engine.sqlite across restarts", async () => {
    const dir = createTempDir();
    const botsDbPath = join(dir, "bots.sqlite");
    const engineDbPath = join(dir, "pi-engine.sqlite");
    const domain = openBotsDomainStore(botsDbPath);

    try {
      const faux = createFauxBrainProvider();
      faux.queueResponses([{ kind: "text", text: "Hello from durable Pi brain!" }]);

      const engine = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux),
      });

      const ensured = await engine.ensureBotSession("bot-alpha", {
        model: faux.modelRef,
        instructions: "Be concise.",
      });
      expect(ensured.rebuiltFromSeed).toBe(false);
      expect(existsSync(engineDbPath)).toBe(true);

      // Atomically persist user turn + outbox entry in bots.sqlite.
      domain.sqlite.transaction((tx) => {
        domain.outbox.enqueue(
          {
            botId: "bot-alpha",
            operationId: "op-greet-1",
            kind: "submit_event",
            payload: { content: "Hi Bot!" },
          },
          tx,
        );
      });

      const dispatcher = createEngineOutboxDispatcher({ outbox: domain.outbox, engine });
      const outcomes = await dispatcher.drainOnce();
      expect(outcomes).toHaveLength(1);
      const firstSubmissionId = outcomes[0]?.submissionId;
      expect(firstSubmissionId).toBeDefined();

      await engine.waitForIdle("bot-alpha");
      expect(faux.callCount).toBe(1);

      // Re-submitting the exact same operationId returns the original submission without calling the model again.
      const replayHandle = await engine.submitEvent({
        botId: "bot-alpha",
        operationId: "op-greet-1",
        content: "Hi Bot!",
      });
      expect(replayHandle.submissionId).toBe(firstSubmissionId);
      const replayOutcome = await replayHandle.wait();
      expect(replayOutcome).toMatchObject({
        status: "done",
        answerText: "Hello from durable Pi brain!",
      });
      expect(faux.callCount).toBe(1);

      await engine.close();

      // Reopen against the same pi-engine.sqlite: operationId deduplication still holds!
      const engine2 = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux),
      });
      const afterRestart = await engine2.submitEvent({
        botId: "bot-alpha",
        operationId: "op-greet-1",
        content: "Hi Bot!",
      });
      expect(afterRestart.submissionId).toBe(firstSubmissionId);
      expect(faux.callCount).toBe(1);
      await engine2.close();
    } finally {
      closeQuietly(domain.sqlite);
    }
  });

  test("enforces (botId, piToolCallId) tool idempotency and bounds/sanitizes oversized tool outputs", async () => {
    const dir = createTempDir();
    const domain = openBotsDomainStore(join(dir, "bots.sqlite"));
    const engineDbPath = join(dir, "pi-engine.sqlite");

    try {
      let sideEffectCount = 0;
      const registry = createBotToolPackRegistry();
      registry.register(
        defineBotToolPack({
          name: "ops",
          description: "Operational tools",
          tools: [
            defineBotTool({
              name: "record_artifact",
              description: "Record an artifact with bounded output",
              inputSchema: z.object({ label: z.string() }),
              effect: "own_write",
              replay: "safe",
              outputLimits: { maxBytes: 48, maxLines: 2, retain: "tail" },
              async execute(input) {
                sideEffectCount += 1;
                return {
                  text: `\u001b[31mline1-${input.label}\u001b[0m\nline2-${input.label}\nline3-${input.label}\nline4-${input.label}\n`,
                };
              },
            }),
          ],
        }),
      );

      const faux = createFauxBrainProvider();
      faux.queueResponses([
        {
          kind: "tool_call",
          id: "call-idem-1",
          name: "record_artifact",
          args: { label: "v1" },
        },
        { kind: "text", text: "Artifact recorded." },
      ]);

      const engine = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux),
        toolPacks: registry,
        toolIdempotency: domain.idempotency,
      });

      await engine.ensureBotSession("bot-idem", {
        model: faux.modelRef,
        toolPackNames: ["ops"],
      });

      const handle = await engine.submitEvent({
        botId: "bot-idem",
        operationId: "op-tool-1",
        content: "Record artifact v1",
      });
      const outcome = await handle.wait();
      expect(outcome).toMatchObject({ status: "done", answerText: "Artifact recorded." });
      expect(sideEffectCount).toBe(1);

      // Idempotency receipt persisted in bots.sqlite keyed by (botId, piToolCallId).
      const receipt = domain.idempotency.get("bot-idem", "call-idem-1");
      expect(receipt?.status).toBe("committed");
      expect(receipt?.toolName).toBe("record_artifact");

      // Tool output delivered to model was ANSI-sanitized and tail-bounded to 2 lines.
      const secondRequest = faux.recordedRequests[1];
      const toolResultMsg = secondRequest?.messages.find((m) => m.role === "toolResult");
      expect(toolResultMsg?.text).not.toContain("\u001b[");
      expect(toolResultMsg?.text).toContain("line4-v1");
      expect(toolResultMsg?.text).not.toContain("line1-v1");

      // A second model call reusing the exact same piToolCallId returns the cached receipt without re-running the side effect!
      faux.queueResponses([
        {
          kind: "tool_call",
          id: "call-idem-1",
          name: "record_artifact",
          args: { label: "v1" },
        },
        { kind: "text", text: "Reused receipt." },
      ]);
      const secondTurn = await engine.submitEvent({
        botId: "bot-idem",
        operationId: "op-tool-2",
        content: "Retry tool call with same callId",
      });
      expect(await secondTurn.wait()).toMatchObject({
        status: "done",
        answerText: "Reused receipt.",
      });
      expect(sideEffectCount).toBe(1);

      await engine.close();
    } finally {
      closeQuietly(domain.sqlite);
    }
  });

  test("records external_send and unsafe-replay tools in_flight before executing and blocks auto-retry with an uncertain outcome after interruption", async () => {
    const dir = createTempDir();
    const domain = openBotsDomainStore(join(dir, "bots.sqlite"));
    const engineDbPath = join(dir, "pi-engine.sqlite");

    try {
      const registry = createBotToolPackRegistry();
      let externalSends = 0;
      let statusSeenDuringExecute: string | undefined;

      registry.register(
        defineBotToolPack({
          name: "external-ops",
          description: "External side-effect tools",
          tools: [
            defineBotTool({
              name: "send_webhook_email",
              description: "Send an external email",
              inputSchema: z.object({ to: z.string() }),
              effect: "external_send",
              replay: "unsafe",
              async execute(_input, ctx) {
                statusSeenDuringExecute = domain.idempotency.get(ctx.botId, ctx.callId)?.status;
                externalSends += 1;
                throw new Error("Simulated crash after external request left the host");
              },
            }),
          ],
        }),
      );

      const faux1 = createFauxBrainProvider();
      faux1.queueResponses([
        {
          kind: "tool_call",
          id: "call-ext-1",
          name: "send_webhook_email",
          args: { to: "ops@example.com" },
        },
        { kind: "text", text: "First attempt errored." },
      ]);

      const engine1 = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux1),
        toolPacks: registry,
        toolIdempotency: domain.idempotency,
      });

      await engine1.ensureBotSession("bot-ext", {
        model: faux1.modelRef,
        toolPackNames: ["external-ops"],
      });

      const first = await engine1.submitEvent({
        botId: "bot-ext",
        operationId: "op-ext-1",
        content: "Notify ops",
      });
      await first.wait();
      expect(statusSeenDuringExecute).toBe("in_flight");
      expect(externalSends).toBe(1);
      expect(domain.idempotency.get("bot-ext", "call-ext-1")?.status).toBe("in_flight");
      await engine1.close();

      // Reopen a fresh engine instance and replay the exact same tool call ID:
      // must NOT auto-retry; must surface an uncertain outcome for the user to decide.
      const faux2 = createFauxBrainProvider();
      faux2.queueResponses([
        {
          kind: "tool_call",
          id: "call-ext-1",
          name: "send_webhook_email",
          args: { to: "ops@example.com" },
        },
        { kind: "text", text: "Outcome unknown; please confirm before retrying." },
      ]);

      const engine2 = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux2),
        toolPacks: registry,
        toolIdempotency: domain.idempotency,
      });

      const replay = await engine2.submitEvent({
        botId: "bot-ext",
        operationId: "op-ext-2",
        content: "Resume after restart",
      });
      await replay.wait();
      expect(externalSends).toBe(1);
      const replayToolResult = faux2.recordedRequests[1]?.messages.findLast(
        (m) => m.role === "toolResult",
      );
      expect(replayToolResult?.text).toContain("uncertain");
      expect(replayToolResult?.text).toContain("not retried automatically");
      await engine2.close();
    } finally {
      closeQuietly(domain.sqlite);
    }
  });

  test("parks tool via ToolPark, survives engine close/reopen, and wakes on signal delivery", async () => {
    const dir = createTempDir();
    const domain = openBotsDomainStore(join(dir, "bots.sqlite"));
    const engineDbPath = join(dir, "pi-engine.sqlite");

    try {
      const registry = createBotToolPackRegistry();
      let createCardCalls = 0;

      registry.register(
        defineBotToolPack({
          name: "guardrails",
          description: "Human approval tools",
          tools: [
            defineBotTool({
              name: "merge_pr",
              description: "Request approval before merging a pull request",
              inputSchema: z.object({ pr: z.number().int().positive() }),
              effect: "own_write",
              replay: "safe",
              async execute(input, ctx) {
                if (ctx.wake?.reason === "signal") {
                  const approved = ctx.wake.payload?.["approved"] === true;
                  const cardId = String(ctx.checkpoint?.["cardId"] ?? "");
                  return {
                    text: approved
                      ? `Merged PR #${input.pr} (card ${cardId})`
                      : `Canceled PR #${input.pr} (card ${cardId})`,
                  };
                }
                createCardCalls += 1;
                const created = domain.cards.create({
                  scopeId: ctx.botId,
                  kind: "guardrail",
                  intentHash: computeIntentHash({ tool: "merge_pr", pr: input.pr }),
                  payload: { action: `Merge PR #${input.pr}` },
                });
                return {
                  kind: "park",
                  signalKey: `decision:${created.card.id}`,
                  until: ctx.now() + 3_600_000,
                  checkpoint: { cardId: created.card.id },
                };
              },
            }),
          ],
        }),
      );

      const faux1 = createFauxBrainProvider();
      faux1.queueResponses([
        { kind: "tool_call", id: "call-merge-42", name: "merge_pr", args: { pr: 42 } },
      ]);

      const engine1 = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux1),
        toolPacks: registry,
        toolIdempotency: domain.idempotency,
        capabilityGate: createCapabilityGate([]),
      });

      await engine1.ensureBotSession("bot-park", {
        model: faux1.modelRef,
        toolPackNames: ["guardrails"],
      });

      const submission = await engine1.submitEvent({
        botId: "bot-park",
        operationId: "op-merge-42",
        content: "Please merge PR #42",
      });

      // Wait until the tool task is durably parked in pi-engine.sqlite.
      await expect
        .poll(async () => (await engine1.inspectBot("bot-park")).parkedTools.length)
        .toBe(1);

      const parkedBeforeClose = (await engine1.inspectBot("bot-park")).parkedTools[0];
      expect(parkedBeforeClose).toBeDefined();
      expect(parkedBeforeClose?.toolName).toBe("merge_pr");
      expect(engine1.getWakeState().active).toBe(false);
      expect(engine1.getWakeState().nextWakeAt).toBeDefined();
      expect(createCardCalls).toBe(1);

      // Close the engine completely while the tool is parked!
      await engine1.close();

      // Reopen a fresh engine instance on the exact same pi-engine.sqlite.
      const faux2 = createFauxBrainProvider();
      faux2.queueResponses([{ kind: "text", text: "PR #42 has been merged after your approval." }]);

      const engine2 = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux2),
        toolPacks: registry,
        toolIdempotency: domain.idempotency,
      });

      const inspectionAfterReopen = await engine2.inspectBot("bot-park");
      expect(inspectionAfterReopen.parkedTools).toHaveLength(1);
      const parked = inspectionAfterReopen.parkedTools[0];
      if (!parked) throw new Error("Expected parked tool after reopen");
      expect(parked.taskId).toBe(parkedBeforeClose?.taskId);
      expect(parked.signalKey).toBe(parkedBeforeClose?.signalKey);

      const pendingCards = domain.cards.list({ scopeId: "bot-park", status: "pending" });
      expect(pendingCards).toHaveLength(1);
      const card = pendingCards[0];
      if (!card) throw new Error("Expected pending decision card");

      // Settle DecisionCard + enqueue deliver_signal in ONE atomic bots.sqlite transaction.
      domain.sqlite.transaction((tx) => {
        const answered = domain.cards.answer(
          {
            id: card.id,
            expectedVersion: card.version,
            answer: { approved: true, note: "LGTM" },
            answeredBy: "device-phone",
          },
          tx,
        );
        expect(answered.ok).toBe(true);
        domain.outbox.enqueue(
          {
            botId: "bot-park",
            operationId: `signal:${card.id}`,
            kind: "deliver_signal",
            payload: {
              taskId: parked.taskId,
              signalKey: parked.signalKey,
              payload: { approved: true, note: "LGTM" },
            },
          },
          tx,
        );
      });

      const dispatcher2 = createEngineOutboxDispatcher({ outbox: domain.outbox, engine: engine2 });
      const dispatched = await dispatcher2.drainOnce();
      expect(dispatched[0]?.signalResult).toBe("delivered");

      // Wait for resumed generation to finish.
      await engine2.waitForIdle("bot-park");
      const finalInspection = await engine2.inspectBot("bot-park");
      expect(finalInspection.parkedTools).toHaveLength(0);
      expect(faux2.callCount).toBe(1);
      const resumedMessages = faux2.recordedRequests[0]?.messages ?? [];
      expect(
        resumedMessages.some(
          (m) => m.role === "toolResult" && m.text.includes(`Merged PR #42 (card ${card.id})`),
        ),
      ).toBe(true);
      expect(submission.operationId).toBe("op-merge-42");

      await engine2.close();
    } finally {
      closeQuietly(domain.sqlite);
    }
  });

  test("mirrors verbatim-verified ConstraintLedger via CompactionHooks and rebuilds losslessly after deleting pi-engine.sqlite", async () => {
    const dir = createTempDir();
    const domain = openBotsDomainStore(join(dir, "bots.sqlite"));
    const engineDbPath = join(dir, "pi-engine.sqlite");

    try {
      domain.souls.set("bot-rebuild", "You are ReleaseBot, careful and terse.");
      domain.memories.set("bot-rebuild", "- Default branch is main.\n- Deploy window is Tuesday.");

      const faux1 = createFauxBrainProvider();
      faux1.queueResponses([
        { kind: "text", text: "Understood, I will never merge without CI." },
        { kind: "text", text: "Got it, I will always use pnpm." },
        { kind: "text", text: "Checked build status: green." },
      ]);

      const adapterOptions: PiBrainAdapterOptions = {
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux1),
        compactionMirror: domain.compactionMirror,
        recoverySeed: domain.recoverySeed,
        compactionKeepRecentTokens: 1,
        extractConstraintCandidates: () => [
          {
            id: "c-ci",
            text: "Never merge PRs without green CI.",
            sourceQuote: "Never merge PRs without green CI.",
          },
          {
            id: "c-pnpm",
            text: "Always use pnpm instead of npm.",
            sourceQuote: "Always use pnpm instead of npm.",
          },
          {
            id: "c-hallucinated",
            text: "Fabricated rule not present in transcript.",
            sourceQuote: "This quote never appeared anywhere in the conversation.",
          },
        ],
      };

      const engine1 = await createPiBrainAdapter(adapterOptions);
      await engine1.ensureBotSession("bot-rebuild", {
        model: faux1.modelRef,
        sections: [
          { key: "soul", content: domain.souls.get("bot-rebuild") ?? "" },
          { key: "memory", content: domain.memories.get("bot-rebuild") ?? "" },
        ],
      });

      const turn1User = "CONSTRAINT: Never merge PRs without green CI.";
      domain.appendMessage("bot-rebuild", "user", turn1User);
      const t1 = await (
        await engine1.submitEvent({
          botId: "bot-rebuild",
          operationId: "op-c1",
          content: turn1User,
        })
      ).wait();
      expect(t1.status).toBe("done");
      if (t1.status === "done") domain.appendMessage("bot-rebuild", "assistant", t1.answerText);

      const turn2User = "CONSTRAINT: Always use pnpm instead of npm.";
      domain.appendMessage("bot-rebuild", "user", turn2User);
      const t2 = await (
        await engine1.submitEvent({
          botId: "bot-rebuild",
          operationId: "op-c2",
          content: turn2User,
        })
      ).wait();
      expect(t2.status).toBe("done");
      if (t2.status === "done") domain.appendMessage("bot-rebuild", "assistant", t2.answerText);

      const turn3User = "Check build status now.";
      domain.appendMessage("bot-rebuild", "user", turn3User);
      const t3 = await (
        await engine1.submitEvent({
          botId: "bot-rebuild",
          operationId: "op-c3",
          content: turn3User,
        })
      ).wait();
      expect(t3.status).toBe("done");
      if (t3.status === "done") domain.appendMessage("bot-rebuild", "assistant", t3.answerText);

      // Run compaction: CompactionHooks.beforeCompact mirrors verbatim-verified ConstraintLedger into bots.sqlite.
      const mirrored = await engine1.compact("bot-rebuild", "Preserve user constraints");
      expect(mirrored).toBeDefined();
      expect(mirrored?.compactionEpoch).toBe(1);
      // Only verbatim-verified entries survive; fabricated constraint is dropped!
      expect(mirrored?.constraints.map((c) => c.id)).toEqual(["c-ci", "c-pnpm"]);
      expect(mirrored?.constraints.every((c) => c.verified)).toBe(true);

      const storedMirror = domain.compactionMirror.getLatest("bot-rebuild");
      if (!storedMirror) throw new Error("Expected stored compaction mirror");
      expect(storedMirror.compactionEpoch).toBe(1);
      expect(storedMirror.constraints.map((c) => c.id)).toEqual(["c-ci", "c-pnpm"]);

      // Update compactedThroughSeq to simulate post-compaction recent messages persisted in bots.sqlite.
      domain.compactionMirror.save({
        ...storedMirror,
        compactedThroughSeq: 4,
      });
      // seq 5 & 6 are turn 3 ("Check build status now." / "Checked build status: green.")
      await engine1.close();

      // WIPE pi-engine.sqlite completely (and WAL/SHM sidecars)!
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${engineDbPath}${suffix}`, { force: true });
      }
      expect(existsSync(engineDbPath)).toBe(false);

      // Open a brand new engine against the wiped path and rebuild from bots.sqlite domain truth.
      const faux2 = createFauxBrainProvider();
      faux2.queueResponses([
        { kind: "text", text: "Continuing seamlessly: CI must be green and pnpm is required." },
      ]);

      const engine2 = await createPiBrainAdapter({
        engineDbPath,
        providerRegistry: createFauxProviderRegistry(faux2),
        compactionMirror: domain.compactionMirror,
        recoverySeed: domain.recoverySeed,
      });

      const rebuilt = await engine2.ensureBotSession("bot-rebuild", {
        model: faux2.modelRef,
      });
      expect(rebuilt.rebuiltFromSeed).toBe(true);

      const continuation = await (
        await engine2.submitEvent({
          botId: "bot-rebuild",
          operationId: "op-after-wipe",
          content: "What rules apply before releasing?",
        })
      ).wait();
      expect(continuation).toMatchObject({
        status: "done",
        answerText: "Continuing seamlessly: CI must be green and pnpm is required.",
      });

      // Verify the rebuilt model context includes SOUL.md, MEMORY.md, verified ConstraintLedger, and post-compaction messages!
      const req = faux2.recordedRequests[0];
      expect(req?.systemPrompt).toContain("ReleaseBot");
      expect(req?.systemPrompt).toContain("Deploy window is Tuesday");
      expect(req?.systemPrompt).toContain("Never merge PRs without green CI.");
      expect(req?.systemPrompt).toContain("Always use pnpm instead of npm.");
      expect(req?.systemPrompt).not.toContain("Fabricated rule");
      expect(req?.messages.some((m) => m.text.includes("Check build status now."))).toBe(true);
      expect(req?.messages.some((m) => m.text.includes("What rules apply before releasing?"))).toBe(
        true,
      );

      await engine2.close();
    } finally {
      closeQuietly(domain.sqlite);
    }
  });

  test("supports deferred tool discovery via createToolSearchExtension", async () => {
    const dir = createTempDir();
    const engineDbPath = join(dir, "pi-engine.sqlite");

    const registry = createBotToolPackRegistry();
    registry.register(
      defineBotToolPack({
        name: "deploy",
        description: "Deployment utilities",
        tools: [
          defineBotTool({
            name: "deploy_preview",
            description: "Deploy a preview build to staging",
            inputSchema: z.object({ branch: z.string() }),
            effect: "own_write",
            deferred: true,
            async execute(input) {
              return { text: `preview:${input.branch}` };
            },
          }),
        ],
      }),
    );

    const faux = createFauxBrainProvider();
    faux.queueResponses([
      { kind: "tool_call", id: "call-search-1", name: "tool_search", args: { query: "preview" } },
      {
        kind: "tool_call",
        id: "call-deploy-1",
        name: "deploy_preview",
        args: { branch: "feat/bots" },
      },
      { kind: "text", text: "Preview deployed for feat/bots." },
    ]);

    const engine = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry: createFauxProviderRegistry(faux),
      toolPacks: registry,
    });

    await engine.ensureBotSession("bot-search", {
      model: faux.modelRef,
      toolPackNames: ["deploy"],
      enableToolSearch: true,
    });

    const outcome = await (
      await engine.submitEvent({
        botId: "bot-search",
        operationId: "op-search-1",
        content: "Deploy a preview for feat/bots",
      })
    ).wait();

    expect(outcome).toMatchObject({
      status: "done",
      answerText: "Preview deployed for feat/bots.",
    });
    // First call did not expose deferred tool directly, only tool_search; second call exposed deploy_preview!
    expect(faux.recordedRequests[0]?.toolNames).toContain("tool_search");
    expect(faux.recordedRequests[0]?.toolNames).not.toContain("deploy_preview");
    expect(faux.recordedRequests[1]?.toolNames).toContain("deploy_preview");

    await engine.close();
  });

  test("identifies which placed input owns each streamed reply across an actual Pi queue", async () => {
    const faux = createFauxBrainProvider({
      tokensPerSecond: 100,
      defaultResponder(request) {
        const user = request.messages.findLast(({ role }) => role === "user");
        return { kind: "text", text: `${user?.text ?? "Reply"} `.repeat(28).trim() };
      },
    });
    const botId = "bot-follow-up";
    const engine = await createPiBrainAdapter({
      engineDbPath: join(createTempDir(), "pi-engine.sqlite"),
      providerRegistry: createFauxProviderRegistry(faux),
    });
    try {
      await engine.ensureBotSession(botId, { model: faux.modelRef });
      const events: BrainStreamEvent[] = [];
      const unsubscribe = await engine.subscribeBotStream?.(botId, (event) => events.push(event));
      try {
        const first = await engine.submitEvent({
          botId,
          operationId: "first",
          content: "First",
        });
        await expect
          .poll(() =>
            events.find((event) => event.kind === "partial" && event.text.startsWith("First")),
          )
          .toMatchObject({ ownerSubmissionId: first.submissionId });
        const second = await engine.submitEvent({
          botId,
          operationId: "second",
          content: "Follow-up",
          whenBusy: "followUp",
        });
        await expect(first.wait()).resolves.toMatchObject({
          status: "done",
          answerText: expect.stringMatching(/^First /),
        });
        await expect
          .poll(() =>
            events.find((event) => event.kind === "partial" && event.text.startsWith("Follow-up")),
          )
          .toMatchObject({ ownerSubmissionId: second.submissionId });
        expect(events.filter(({ kind }) => kind === "generation_inputs")).toMatchObject([
          { ownerSubmissionId: first.submissionId, submissionIds: [first.submissionId] },
          { ownerSubmissionId: second.submissionId, submissionIds: [second.submissionId] },
        ]);
        await expect(second.wait()).resolves.toMatchObject({
          status: "done",
          answerText: expect.stringMatching(/^Follow-up /),
        });
      } finally {
        await unsubscribe?.();
      }
    } finally {
      await engine.close();
    }
  });

  test("aborts a placed provider request and returns its committed partial reply", async () => {
    const faux = createFauxBrainProvider({
      tokensPerSecond: 25,
      defaultResponder: () => ({ kind: "text", text: "A partial reply. ".repeat(500) }),
    });
    const engine = await createPiBrainAdapter({
      engineDbPath: join(createTempDir(), "pi-engine.sqlite"),
      providerRegistry: createFauxProviderRegistry(faux),
    });
    try {
      await engine.ensureBotSession("bot-stop", { model: faux.modelRef, sections: [] });
      const partials: string[] = [];
      const unsubscribe = await engine.subscribeBotStream?.("bot-stop", (event) => {
        if (event.kind === "partial") partials.push(event.text);
      });
      try {
        const handle = await engine.submitEvent({
          botId: "bot-stop",
          operationId: "stop-1",
          content: "Start a long answer",
        });
        await expect.poll(() => partials.at(-1)).toContain("A partial");
        await expect(handle.abort({ queuedOnly: true })).resolves.toBe("already_placed");
        await expect(handle.abort()).resolves.toBe("aborted");
        await expect(handle.wait()).resolves.toMatchObject({
          status: "unanswered",
          reason: "aborted",
          partialText: expect.stringContaining("A partial"),
        });
      } finally {
        await unsubscribe?.();
      }
    } finally {
      await engine.close();
    }
  });

  test("streams partial updates, supports defaultResponder, and cleanly deletes bot sessions", async () => {
    const dir = createTempDir();
    const engineDbPath = join(dir, "pi-engine.sqlite");

    const faux = createFauxBrainProvider({
      tokensPerSecond: 1000,
      defaultResponder: (request) => {
        const lastUser = request.messages.toReversed().find((m) => m.role === "user");
        return { kind: "text", text: `Reply to: ${lastUser?.text ?? "empty"}` };
      },
    });

    const engine = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry: createFauxProviderRegistry(faux),
    });

    await engine.ensureBotSession("bot-delete", {
      model: faux.modelRef,
      sections: [{ key: "soul", content: "You are helpful." }],
    });

    const observed: string[] = [];
    const unsubscribe = engine.subscribeBotStream
      ? await engine.subscribeBotStream("bot-delete", (event) => {
          if (event.kind === "partial") observed.push(event.text);
        })
      : async () => {};

    const outcome = await (
      await engine.submitEvent({
        botId: "bot-delete",
        operationId: "op-del-1",
        content: "Hello streaming world",
      })
    ).wait();
    expect(outcome).toMatchObject({
      status: "done",
      answerText: "Reply to: Hello streaming world",
    });
    expect(outcome.status === "done" && typeof outcome.answerId === "string").toBe(true);
    await unsubscribe();

    await engine.deleteBotSession("bot-delete");
    await expect(
      engine.submitEvent({
        botId: "bot-delete",
        operationId: "op-del-2",
        content: "Should fail after delete",
      }),
    ).rejects.toThrow(/No brain session initialized/);

    await engine.close();

    // After reopen, the deleted bot stays removed from SigoBotRegistryDoc.
    const engine2 = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry: createFauxProviderRegistry(faux),
    });
    const inspected = await engine2.inspectBot("bot-delete");
    expect(inspected.activeTasks).toBe(0);
    expect(inspected.parkedTools).toHaveLength(0);
    await expect(
      engine2.submitEvent({
        botId: "bot-delete",
        operationId: "op-del-3",
        content: "Still gone",
      }),
    ).rejects.toThrow(/No brain session initialized/);
    await engine2.close();
  });
});
