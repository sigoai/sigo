import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createBot,
  deleteBot,
  getBot,
  listBots,
  markBotRead,
  saveBotDocument,
  sendBotMessage,
  streamBots,
  updateBot,
  type BotApiTransport,
} from "@sigo/bots/client";
import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  BOT_CONVERSATION_VERSION_MISMATCH,
  botReplyText,
} from "@sigo/bots/contract";
import type { BotStreamEvent } from "@sigo/bots/contract";
import { readTopicFrames, topicBody } from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";
import { createFakeCodingPlan, type FakeCodingPlan } from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const running: HostDaemon[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-bots-"));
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
  for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
  rmSync(root, { recursive: true, force: true });
});

async function startTestHostDaemon(options?: {
  stateDirectory?: string;
  codingPlan?: FakeCodingPlan;
}) {
  const stateDirectory = options?.stateDirectory ?? join(root, "state");
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    ...(options?.codingPlan && {
      modelAccess: {
        loginShell: options.codingPlan.loginShell,
        cliSubprocess: options.codingPlan.cliSubprocess,
      },
    }),
  });
  if (started.kind !== "started") throw new Error("Host daemon failed to start.");
  running.push(started.hostDaemon);

  const launchUrl = started.hostDaemon.localWorkbenchUrl();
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

  const baseTransport: BotApiTransport = {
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
        throw new Error(`HTTP ${response.status}: ${text}`);
      }
      return response.json();
    },
    openStream(path, body, signal) {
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
  const transport = baseTransport;

  return { hostDaemon: started.hostDaemon, stateDirectory, origin, cookie, transport };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("Host daemon Bots API & Pi brain integration", () => {
  test("selects the conversation protocol before reading or opening the stream", async () => {
    const { transport } = await startTestHostDaemon();
    const { bot } = await createBot(transport, {
      name: "Protocol test",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    for (const path of [BOT_API_PATHS.get, BOT_API_PATHS.stream]) {
      for (const body of [{ botId: bot.id }, { botId: bot.id, protocolVersion: 1 }]) {
        const response = await transport.openStream(path, body);
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toEqual({
          error: BOT_CONVERSATION_VERSION_MISMATCH,
        });
      }
      const missing = await transport.openStream(path, {
        botId: "bot_ffffffffffff",
        protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      });
      expect(missing.status).toBe(404);
      await expect(missing.json()).resolves.toEqual({ error: "bot_not_found" });
    }
    const conversation = await getBot(transport, bot.id);
    expect(conversation.bot.id).toBe(bot.id);
    const controller = new AbortController();
    await streamBots(transport, {
      botId: bot.id,
      signal: controller.signal,
      onEvent(event) {
        expect(event).toMatchObject({
          kind: "snapshot",
          conversation: { bot: { id: bot.id } },
        });
        controller.abort();
      },
    });
  });

  test("resumes Bots with only the missing events, confirms an unchanged cursor, and snapshots a stale cursor", async () => {
    const { transport } = await startTestHostDaemon();
    const open = async (cursor?: TopicCursor) => {
      const response = await transport.openStream(BOT_API_PATHS.stream, {
        protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
        subscription: true,
        cursor,
      });
      expect(response.status).toBe(200);
      if (!response.body) throw new Error("Awaiting a Bots topic body.");
      return readTopicFrames(topicBody(response.body));
    };

    const initial = await open();
    const snapshot = (await initial.next()).value;
    if (!snapshot || snapshot.kind !== "snapshot") throw new Error("Missing Bots snapshot.");
    expect((await initial.next()).value).toEqual({ kind: "caught-up", cursor: snapshot.cursor });
    await initial.return(undefined);

    const same = await open(snapshot.cursor);
    expect((await same.next()).value).toEqual({ kind: "caught-up", cursor: snapshot.cursor });
    await same.return(undefined);

    const { bot } = await createBot(transport, {
      name: "Topic update",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    const resumed = await open(snapshot.cursor);
    const delta = (await resumed.next()).value;
    expect(delta).toMatchObject({ kind: "changes", from: snapshot.cursor });
    expect(JSON.stringify(delta)).toContain(bot.id);
    if (!delta || delta.kind !== "changes") throw new Error("Missing Bots changes.");
    expect((await resumed.next()).value).toEqual({ kind: "caught-up", cursor: delta.cursor });
    await resumed.return(undefined);

    const stale = await open({ generation: randomUUID(), seq: 1 });
    expect((await stale.next()).value).toMatchObject({
      kind: "snapshot",
      cursor: delta.cursor,
      value: { bots: [expect.objectContaining({ id: bot.id })] },
    });
    await stale.return(undefined);
  });

  test("creates Bot, streams memory-updating turn with receipt, steers active turn, persists across restart, and deletes cleanly", async () => {
    const firstStepStarted = createDeferred();
    const releaseFirstStep = createDeferred();

    const provider = createFakeCodingPlan();
    provider.queueResponses([
      // Turn 1: bot updates MEMORY.md via bot_update_memory tool during an untainted user turn.
      {
        kind: "tool_call",
        id: "call-memory-1",
        name: "bot_update_memory",
        args: {
          entry: "Prefer Vitest over Node test runner.",
          summary: "Saved to MEMORY.md: Prefer Vitest over Node test runner.",
        },
      },
      {
        kind: "text",
        text: "Saved your Vitest preference to MEMORY.md.",
      },
      // Turn 2: slow step that pauses so user can interject & steer cleanly at the next boundary!
      {
        kind: "fn",
        respond: async () => {
          firstStepStarted.resolve();
          await releaseFirstStep.promise;
          return {
            kind: "tool_call",
            id: "call-read-materials",
            name: "bot_read_materials",
            args: { document: "memory" },
          };
        },
      },
      {
        kind: "fn",
        respond: (request) => {
          const sawSteer = request.messages.some(
            (m) => m.role === "user" && m.text.includes("focus only on Safari"),
          );
          return {
            kind: "text",
            text: sawSteer
              ? "Steered cleanly: focusing only on Safari."
              : "Finished without steering.",
          };
        },
      },
    ]);

    const env = await startTestHostDaemon({ codingPlan: provider });

    // 1. Create a Bot with imported SOUL.md, MEMORY.md, and AGENTS.md.
    const created = await createBot(env.transport, {
      name: "Nova",
      preset: "issue-to-pr",
      avatar: { seed: 5, tone: 5 },
      responsibility: "Turns issues into verified PRs.",
      imports: {
        soul: "# Nova\n\nFollow repo rules.",
        memory: "# Memory\n\n- Run pnpm check before PR.",
        agents: "Never commit secrets.",
      },
    });
    expect(created.bot.name).toBe("Nova");
    expect(created.bot.memoryNoteCount).toBe(1);

    const botDir = join(env.stateDirectory, "bots", created.bot.id);
    expect(existsSync(join(botDir, "SOUL.md"))).toBe(true);
    expect(existsSync(join(botDir, "MEMORY.md"))).toBe(true);
    expect(readFileSync(join(botDir, "SOUL.md"), "utf8")).toContain("Never commit secrets.");

    // 2. Open live NDJSON stream for this Bot.
    const streamAbort = new AbortController();
    const streamEvents: BotStreamEvent[] = [];
    const streamPromise = streamBots(env.transport, {
      botId: created.bot.id,
      signal: streamAbort.signal,
      onEvent: (event) => streamEvents.push(event),
    }).catch(() => undefined);

    await expect.poll(() => streamEvents.some((e) => e.kind === "snapshot")).toBe(true);

    // 3. Send message triggering MEMORY.md update tool call.
    await sendBotMessage(env.transport, {
      botId: created.bot.id,
      text: "Remember: Prefer Vitest over Node test runner.",
      operationId: "op-comp-1",
    });

    await expect
      .poll(() =>
        streamEvents.some(
          (e) =>
            e.kind === "conversation_item" &&
            e.item.kind === "assistant_message" &&
            botReplyText(e.item.parts).includes("Saved your Vitest preference"),
        ),
      )
      .toBe(true);

    const afterTurn1 = await getBot(env.transport, created.bot.id);
    expect(afterTurn1.bot.unread).toBe(true);
    expect(afterTurn1.bot.memoryNoteCount).toBe(2);
    expect(readFileSync(join(botDir, "MEMORY.md"), "utf8")).toContain(
      "- Prefer Vitest over Node test runner.",
    );

    const activity = afterTurn1.items.find((item) => item.kind === "activity_summary");
    if (activity?.kind !== "activity_summary") {
      throw new Error("Expected activity_summary item");
    }
    expect(activity.label).toMatch(/^Worked for /);
    expect(
      activity.entries.some(
        (entry) =>
          entry.kind === "memory_receipt" &&
          entry.addedLine.includes("Prefer Vitest over Node test runner."),
      ),
    ).toBe(true);

    // 4. Mark read syncs readSeq -> unread becomes false.
    const marked = await markBotRead(env.transport, created.bot.id, afterTurn1.bot.lastMessageSeq);
    expect(marked.bot.unread).toBe(false);

    // 5. Start Turn 2 and interject while it is active -> steers cleanly at the next boundary!
    const turn2Sent = await sendBotMessage(env.transport, {
      botId: created.bot.id,
      text: "Investigate checkout failures",
      operationId: "op-comp-2",
    });
    expect(turn2Sent.steered).toBe(false);
    await firstStepStarted.promise;

    const interjection = await sendBotMessage(env.transport, {
      botId: created.bot.id,
      text: "Actually, focus only on Safari.",
      operationId: "op-comp-3",
    });
    expect(interjection.steered).toBe(true);

    releaseFirstStep.resolve();

    await expect
      .poll(() =>
        streamEvents.some(
          (e) =>
            e.kind === "conversation_item" &&
            e.item.kind === "assistant_message" &&
            botReplyText(e.item.parts).includes("Steered cleanly: focusing only on Safari."),
        ),
      )
      .toBe(true);

    // 6. Edit SOUL.md via Materials API.
    const savedSoul = await saveBotDocument(
      env.transport,
      created.bot.id,
      "soul",
      "# Nova\n\nUpdated rules via Materials.",
    );
    expect(savedSoul.document.content).toContain("Updated rules via Materials.");

    // 7. Pause & verify messaging returns 409 bot_paused, then resume.
    const paused = await updateBot(env.transport, { botId: created.bot.id, action: "pause" });
    expect(paused.bot.status).toBe("paused");
    await expect(
      sendBotMessage(env.transport, {
        botId: created.bot.id,
        text: "Hello while paused",
        operationId: "op-paused-fail",
      }),
    ).rejects.toThrow(/409/);
    const resumed = await updateBot(env.transport, { botId: created.bot.id, action: "resume" });
    expect(resumed.bot.status).toBe("active");

    streamAbort.abort();
    await streamPromise;

    // 8. Restart Host daemon on the same stateDirectory -> Bots & history persist cleanly.
    await env.hostDaemon.stop();
    running.pop();

    const restarted = await startTestHostDaemon({ stateDirectory: env.stateDirectory });
    const listedAfterRestart = await listBots(restarted.transport);
    expect(listedAfterRestart.bots).toHaveLength(1);
    expect(listedAfterRestart.bots[0]?.id).toBe(created.bot.id);

    const loadedAfterRestart = await getBot(restarted.transport, created.bot.id);
    expect(
      loadedAfterRestart.items.some(
        (item) =>
          item.kind === "assistant_message" &&
          botReplyText(item.parts).includes("Steered cleanly: focusing only on Safari."),
      ),
    ).toBe(true);

    // 9. Delete Bot -> removes bot_* records, pi-engine state, and Bot files cleanly.
    const deleted = await deleteBot(restarted.transport, created.bot.id);
    expect(deleted).toEqual({ deleted: true, botId: created.bot.id });
    expect(existsSync(botDir)).toBe(false);
    expect((await listBots(restarted.transport)).bots).toHaveLength(0);
    await expect(getBot(restarted.transport, created.bot.id)).rejects.toThrow(/404/);
  });
});
