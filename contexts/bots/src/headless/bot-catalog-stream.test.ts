import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { BOT_CONVERSATION_PROTOCOL_VERSION, type BotTaskInboxEntry } from "../contract.ts";
import { environmentBotsFor } from "./bot-cache.ts";
import { acquireBotCatalog, retryBotCatalog } from "./bot-catalog-stream.ts";
import { botQueryKeys } from "./bot-query-options.ts";

const environmentId = "computer_a";
const environmentKey = "transfer:computer_a";

const entry = (taskId: string, title: string): BotTaskInboxEntry => ({
  kind: "bot_task",
  environmentId,
  botId: "bot_abc00001",
  botName: "Iris",
  botAvatar: { seed: 1, tone: 1 },
  taskId,
  taskNumber: 4,
  title,
  status: "needs_you",
  inboxGroup: "attention",
  unread: true,
  since: 1,
  updatedAt: 1,
});
const frame = (event: object, inbox?: object) => ({
  eventJson: JSON.stringify(event),
  ...(inbox && { inbox }),
});
const snapshot = (inbox?: object) =>
  frame(
    {
      kind: "snapshot",
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      revision: 1,
      environmentId,
      bots: [],
    },
    inbox,
  );
const reset = (...entries: BotTaskInboxEntry[]) => ({
  reset: true,
  entriesJson: entries.map((item) => JSON.stringify(item)),
});
const updated = (revision: number, inbox?: object) =>
  frame({ kind: "bots_updated", revision, bots: [] }, inbox);

/** Yields the frames and then stays open, like a healthy subscription. */
async function* open(call: FakeRpcCall, frames: readonly object[]) {
  yield* frames;
  await new Promise((resolve) => call.signal?.addEventListener("abort", resolve));
}

let release: (() => void) | undefined;

function watch(stream: (call: FakeRpcCall) => AsyncIterable<unknown> | Iterable<unknown>) {
  const queries = createTestQueryClient();
  const unary = vi.fn(async (): Promise<unknown> => ({ environmentId, revision: 9 }));
  const streams = vi.fn(stream);
  release = acquireBotCatalog(queries, {
    environmentId,
    environmentKey,
    name: "Studio",
    avoidWake: false,
    rpc: createFakeRpcClient(unary, streams),
    snapshots: {
      readPresence: async () => ({ queuedCount: 0, quotaExhausted: false, plaintext: null }),
      readConversation: async () => Promise.reject(new Error("no snapshot")),
      readArchivePage: async () => Promise.reject(new Error("no snapshot")),
    },
  });
  return {
    streams,
    problem: () => environmentBotsFor(queries).problems.getState().get(environmentKey),
    inbox: () =>
      queries
        .getQueryData<{ entries: readonly BotTaskInboxEntry[] }>(botQueryKeys.inbox(environmentKey))
        ?.entries.map(({ taskId, title }) => [taskId, title]),
    localTasks: () =>
      queries.getQueryData<{ localTasks: unknown }>(botQueryKeys.inbox(environmentKey))?.localTasks,
    cardsAreStale: (botId: string) =>
      queries.getQueryState(botQueryKeys.localTasks(environmentKey, botId))?.isInvalidated,
    seedCards: (botId: string) =>
      queries.setQueryData(botQueryKeys.localTasks(environmentKey, botId), []),
    inboxIsStale: () => queries.getQueryState(botQueryKeys.inbox(environmentKey))?.isInvalidated,
    retry: () => retryBotCatalog(queries, environmentKey),
    seedInbox: () =>
      queries.setQueryData(botQueryKeys.inbox(environmentKey), {
        environmentId,
        revision: 0,
        entries: [],
      }),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  release?.();
  release = undefined;
  vi.useRealTimers();
});

test("the stream alone keeps the Bot Inbox current", async () => {
  const bots = watch((call) =>
    open(call, [
      snapshot(reset(entry("one", "First"), entry("two", "Second"))),
      updated(2, {
        entriesJson: [JSON.stringify(entry("two", "Renamed"))],
        removedTaskIds: ["one"],
      }),
      updated(3),
    ]),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(bots.streams.mock.calls[0]?.[0].input).toMatchObject({ includeInbox: true });
  expect(bots.inbox()).toEqual([["two", "Renamed"]]);
  expect(bots.inboxIsStale()).toBe(false);
});

test("the stream names the Local Tasks that wait, and their cards are read again", async () => {
  const waiting = { taskId: "t1", botId: "iris", title: "Fix the login page", since: 7 };
  const bots = watch((call) =>
    open(call, [
      snapshot({ ...reset(), localTasks: { entries: [{ ...waiting, waitsFor: 1 }] } }),
      // Says nothing about Local Tasks, so they still wait.
      updated(2, { removedTaskIds: ["other"] }),
    ]),
  );
  bots.seedCards("iris");
  await vi.advanceTimersByTimeAsync(0);
  expect(bots.localTasks()).toEqual([{ ...waiting, waitsFor: "review" }]);
  expect(bots.cardsAreStale("iris")).toBe(true);
});

test("a Local Task that was answered elsewhere leaves the Inbox", async () => {
  const waiting = { taskId: "t1", botId: "iris", title: "Fix the login page", since: 7 };
  const bots = watch((call) =>
    open(call, [
      snapshot({ ...reset(), localTasks: { entries: [{ ...waiting, waitsFor: 2 }] } }),
      updated(2, { localTasks: { entries: [{ ...waiting, waitsFor: 99 }] } }),
    ]),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(bots.localTasks()).toEqual([]);
});

test("an older Host daemon that streams no Inbox still has it read again", async () => {
  const bots = watch((call) => open(call, [snapshot(), updated(2)]));
  bots.seedInbox();
  await vi.advanceTimersByTimeAsync(0);
  expect(bots.inboxIsStale()).toBe(true);
  expect(bots.problem()).toBeUndefined();
});

test("Bots that keep failing are a problem of the Bots, tried again ever more rarely", async () => {
  const bots = watch(() => {
    throw new DaemonRpcError(StatusCode.INTERNAL, "", "no such column: stale_reason");
  });
  await vi.advanceTimersByTimeAsync(0);
  // One failure that the next try repairs is not worth a word.
  expect(bots.problem()).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(bots.problem()).toBe("failing");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(bots.streams.mock.calls.length).toBeLessThanOrEqual(8);
});

test.each([
  [StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.STORE_MIGRATION_DRIFT, "needsFix"],
  [StatusCode.UNIMPLEMENTED, "", "needsUpdate"],
  [StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.BOT_CONVERSATION_VERSION_MISMATCH, "needsUpdate"],
])("status %s with code '%s' is %s at once", async (status, code, problem) => {
  const bots = watch(() => {
    throw new DaemonRpcError(status, code, "refused");
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(bots.problem()).toBe(problem);
});

test("Try again asks at once, and an answer ends the problem", async () => {
  let broken = true;
  const bots = watch((call) => {
    if (broken) throw new DaemonRpcError(StatusCode.INTERNAL, "", "disk I/O error");
    return open(call, [snapshot(reset())]);
  });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(bots.problem()).toBe("failing");
  broken = false;
  const tried = bots.streams.mock.calls.length;
  bots.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(bots.streams).toHaveBeenCalledTimes(tried + 1);
  expect(bots.problem()).toBeUndefined();
});

test("one unreadable event does not end the subscription", async () => {
  let tries = 0;
  const bots = watch((call) =>
    open(call, ++tries === 1 ? [snapshot(reset()), frame({ kind: "?" })] : [snapshot(reset())]),
  );
  await vi.advanceTimersByTimeAsync(1_000);
  expect(bots.streams).toHaveBeenCalledTimes(2);
  expect(bots.problem()).toBeUndefined();
});

test.each([
  ["as the first event", [frame({ kind: "?" })]],
  ["after a readable snapshot", [snapshot(reset()), frame({ kind: "?" })]],
])("Bots that stay unreadable %s are a problem of the Bots", async (_, frames) => {
  let broken = true;
  const bots = watch((call) =>
    open(
      call,
      broken ? frames : [snapshot(reset()), frame({ kind: "heartbeat", revision: 1, at: 1 })],
    ),
  );
  await vi.advanceTimersByTimeAsync(1_000);
  // Every try from here on meets the same event.
  for (let second = 0; second < 60; second++) {
    expect(bots.problem()).toBe("failing");
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(bots.streams.mock.calls.length).toBeLessThanOrEqual(8);
  broken = false;
  bots.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(bots.problem()).toBeUndefined();
});

test("a lost connection is the computer's, not a problem of its Bots", async () => {
  const bots = watch(() => {
    throw new Error("The connection was lost.");
  });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(bots.streams.mock.calls.length).toBeGreaterThan(2);
  expect(bots.problem()).toBeUndefined();
});
