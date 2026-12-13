import { inboxEventSchema, type InboxEntry, type TerminalInbox } from "@sigo/terminals/contract";
import { expect, test, vi } from "vitest";

import { streamInbox } from "../src/workbench.ts";

// Workbench stream lifecycle (SIGO-121): the desktop main process no longer forwards over a local listener; protocol handlers return this `Response` directly.
// It wires the workbench window's lifetime to `access.watch` (same pattern as apps/desktop/src/local-workbench.ts): closing the window aborts lifetime,
// ending any active Inbox stream on the server and releasing its projection subscription; consumer cancellation (renderer dropping the read) also releases it.
// Terminal screens go through the data channel (ADR-0028); see terminal-data-channel.test.ts.

/** Window lifetime wiring matching the desktop main process. */
function workbenchWindow() {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  return {
    close: () => lifetime.abort(),
    access: {
      controlScopeId: "window-1",
      holder: () => ({ kind: "computer" }) as const,
      active: () => !signal.aborted,
      mayControl: () => !signal.aborted,
      authorize: () => undefined,
      watch(controller: AbortController) {
        const abort = () => controller.abort();
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
        return () => signal.removeEventListener("abort", abort);
      },
    },
  };
}

async function readLines(reader: ReadableStreamDefaultReader<string>, count: number) {
  let text = "";
  while (text.split("\n").length <= count) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
  }
  return text
    .split("\n")
    .slice(0, count)
    .map((line): unknown => JSON.parse(line));
}

/** Fake Inbox projection: tracks subscriber count, replaces the Inbox on `publish`, and notifies subscribers. */
function fakeInbox() {
  let inbox: TerminalInbox = { entries: [], fallback: null };
  const listeners = new Set<() => void>();
  return {
    listeners,
    publish(next: TerminalInbox) {
      inbox = next;
      for (const listener of listeners) listener();
    },
    source: {
      current: () => ({ inbox }),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

test("关闭工作台窗口：进行中的 Inbox 流在服务端结束，投影订阅被放掉", async () => {
  const agents = fakeInbox();
  const window = workbenchWindow();
  const response = streamInbox(agents.source, window.access);
  expect(response.status).toBe(200);
  if (!response.body) throw new Error("Inbox 流没有响应体。");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  expect(await readLines(reader, 1)).toEqual([
    { kind: "snapshot", inbox: { entries: [], fallback: null } },
  ]);
  expect(agents.listeners.size).toBe(1);

  window.close();
  await expect(reader.read()).resolves.toEqual({ done: true, value: undefined });
  expect(agents.listeners.size).toBe(0);
});

test("渲染进程放弃读取：Inbox 流取消后投影订阅被放掉", async () => {
  const agents = fakeInbox();
  const response = streamInbox(agents.source, workbenchWindow().access);
  await response.body?.cancel();
  expect(agents.listeners.size).toBe(0);
});

test("Inbox 流积压超过上限：以错误断开并放掉订阅，客户端重连后从新快照开始", async () => {
  const agents = fakeInbox();
  const response = streamInbox(agents.source, workbenchWindow().access);
  const reader = response.body?.getReader();
  // Consumer does not read: each time swap in a large fallback with a different title (a changed fallback list sends a full snapshot) until backlog exceeds the limit.
  for (let round = 0; round < 40 && agents.listeners.size; round++)
    agents.publish({
      entries: [],
      fallback: [
        {
          reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
          title: `${round}`.padEnd(64 * 1024, "x"),
        },
      ],
    });
  expect(agents.listeners.size).toBe(0);
  await expect(reader?.read()).rejects.toThrow("inbox stream backlog");
});

/** An active Inbox entry whose title is padded to 64 KiB so a few entries push backlog past the limit. */
function bulkyEntry(address: string): InboxEntry {
  return {
    reference: { environmentId: "env-1", coreId: "core-1", address },
    createdAt: null,
    group: "active",
    state: "working",
    title: address.padEnd(64 * 1024, "x"),
    agent: null,
    kind: null,
    message: null,
    progress: null,
    since: null,
    turn: 0,
    parent: null,
    cwd: null,
    request: null,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
  };
}

test("一次投影变化的增量把积压推过上限：流断开后不再写，不抛进投影的通知循环，后面的订阅者照常收到", async () => {
  const agents = fakeInbox();
  const response = streamInbox(agents.source, workbenchWindow().access);
  const reader = response.body?.getReader();
  const after = vi.fn();
  agents.source.subscribe(after);
  // Consumer does not read; a delta of 20 x 64 KiB entries (1.25 MiB total) is written in one notification and overflows mid-write.
  const entries = Array.from({ length: 20 }, (_, index) => bulkyEntry(`t${index}`));
  expect(() => agents.publish({ entries, fallback: null })).not.toThrow();
  expect(after).toHaveBeenCalledTimes(1);
  expect(agents.listeners.size).toBe(1);
  await expect(reader?.read()).rejects.toThrow("inbox stream backlog");
});

test("请求方中止（渲染进程放弃 fetch，没走 cancel）：Inbox 流结束并放掉订阅", async () => {
  const agents = fakeInbox();
  const request = new AbortController();
  const response = streamInbox(agents.source, workbenchWindow().access, request.signal);
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error("Inbox 流没有响应体。");
  await readLines(reader, 1);
  expect(agents.listeners.size).toBe(1);
  request.abort();
  expect(agents.listeners.size).toBe(0);
  await expect(reader.read()).resolves.toEqual({ done: true, value: undefined });
});

test("Inbox resumes with changes since its checkpoint and falls back when the sequence is unknown", async () => {
  const agents = fakeInbox();
  const access = workbenchWindow().access;
  const first = streamInbox(agents.source, access, undefined, {})
    .body?.pipeThrough(new TextDecoderStream())
    .getReader();
  if (!first) throw new Error("Missing Inbox stream");
  const start = inboxEventSchema.parse((await readLines(first, 1))[0]);
  expect(start).toMatchObject({ kind: "snapshot", cursor: { seq: 1 } });
  if (!start.cursor) throw new Error("Missing Inbox cursor");
  await first.cancel();
  agents.publish({ entries: [{ ...bulkyEntry("t1"), title: "Current request" }], fallback: null });

  const resumed = streamInbox(agents.source, access, undefined, { cursor: start.cursor })
    .body?.pipeThrough(new TextDecoderStream())
    .getReader();
  if (!resumed) throw new Error("Missing resumed Inbox stream");
  expect(await readLines(resumed, 1)).toEqual([
    expect.objectContaining({
      kind: "entry",
      entry: expect.objectContaining({ title: "Current request" }),
      cursor: { id: start.cursor.id, seq: 2 },
    }),
  ]);
  await resumed.cancel();

  const fallback = streamInbox(agents.source, access, undefined, {
    cursor: { ...start.cursor, seq: 999 },
  })
    .body?.pipeThrough(new TextDecoderStream())
    .getReader();
  if (!fallback) throw new Error("Missing fallback Inbox stream");
  expect(await readLines(fallback, 1)).toEqual([expect.objectContaining({ kind: "snapshot" })]);
  await fallback.cancel();
});
