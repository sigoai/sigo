import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { InboxMarks, type InboxSource } from "@sigo/notifications/server";
import {
  NO_INBOX_MARK,
  type InboxEntry,
  type InboxResolution,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { afterEach, expect, test } from "vitest";

// Environment-side Inbox marks: read state is keyed by entry identity and resets on a new turn; when a snooze expires and the request is still active, it returns to unread
// with a "reminded" mark, or is discarded if expired; mute is keyed by terminal (address + createdAt), deleted after terminal exit, without affecting new terminals.
// Two InboxMarks instances open the same directory to simulate separate connections from Host daemon and the desktop main process.

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const step of cleanup.splice(0).toReversed()) step();
});

const reference = (address: string): TerminalReference => ({
  environmentId: "env",
  coreId: "core",
  address,
});

function entry(address: string, patch: Partial<InboxEntry> = {}): InboxEntry {
  return {
    reference: reference(address),
    createdAt: 100,
    group: "attention",
    state: "blocked",
    title: address,
    agent: null,
    kind: "question",
    message: "继续吗？",
    progress: null,
    since: 1000,
    turn: 1,
    parent: null,
    cwd: null,
    request: { reference: reference(address), createdAt: 100, turn: 1, blockedAt: 1000 },
    mark: NO_INBOX_MARK,
    ...patch,
  };
}

/** Controllable projection: addresses in `live` count as live terminals (whether in Inbox or not); all others are finished. */
function projection() {
  let inbox: TerminalInbox = { entries: [], fallback: null };
  const live = new Set<string>();
  const listeners = new Set<() => void>();
  const source: InboxSource = {
    current: () => ({
      inbox,
      resolve: (target): InboxResolution => {
        const { address } = "reference" in target ? target.reference : target;
        return live.has(address)
          ? { status: "current", reference: reference(address) }
          : { status: "terminal_unavailable" };
      },
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    set(entries: InboxEntry[], extraLive: string[] = []) {
      inbox = { entries, fallback: null };
      live.clear();
      for (const { reference } of entries) live.add(reference.address);
      for (const address of extraLive) live.add(address);
      for (const listener of listeners) listener();
    },
  };
}

function open(options: { now?: () => number; snoozeMs?: number } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "sigo-marks-"));
  const marks = new InboxMarks(directory, "env", options);
  cleanup.push(() => {
    marks.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, marks };
}

const markOf = (marks: InboxMarks, value: InboxEntry) =>
  marks.decorate({ entries: [value], fallback: null }).entries[0]?.mark;

test("已读按条目身份记：同一请求保持已读，新 turn 或换了状态变回未读", () => {
  const { marks } = open();
  marks.mark("read", entry("t1"));
  expect(markOf(marks, entry("t1"))).toEqual({ ...NO_INBOX_MARK, read: true });
  // New turn: request identity changed.
  expect(markOf(marks, entry("t1", { turn: 2 }))?.read).toBe(false);
  // Same turn entering working: state changed.
  expect(markOf(marks, entry("t1", { state: "working", group: "active", since: 2000 }))?.read).toBe(
    false,
  );
  // New terminal at the same address.
  expect(markOf(marks, entry("t1", { createdAt: 200 }))?.read).toBe(false);
});

test("写入标记即通知订阅者，取消订阅后不再收到（设备 A 标已读，设备 B 的流立刻看到）", () => {
  const { marks } = open();
  let notified = 0;
  const off = marks.subscribe(() => (notified += 1));
  marks.mark("read", entry("t1"));
  expect(notified).toBe(1);
  expect(markOf(marks, entry("t1"))?.read).toBe(true);
  off();
  marks.mark("mute", entry("t1"));
  expect(notified).toBe(1);
});

test("稍后提醒：到点前收起；到点时请求仍有效就回到未读并记下已提醒", () => {
  let now = 10_000;
  const { marks } = open({ now: () => now, snoozeMs: 60_000 });
  const { source, set } = projection();
  set([entry("t1")]);
  marks.mark("read", entry("t1"));
  marks.mark("snooze", entry("t1"));
  expect(markOf(marks, entry("t1"))).toEqual({
    read: true,
    snoozedUntil: 70_000,
    remindedAt: null,
    muted: false,
  });
  expect(marks.nextDue()).toBe(70_000);
  now = 69_999;
  marks.settle(source);
  expect(markOf(marks, entry("t1"))?.snoozedUntil).toBe(70_000);
  now = 70_000;
  marks.settle(source);
  expect(markOf(marks, entry("t1"))).toEqual({
    read: false,
    snoozedUntil: null,
    remindedAt: 70_000,
    muted: false,
  });
  expect(marks.nextDue()).toBeUndefined();
  // Request subsequently handled (entered a new state): reminded mark is cleared.
  set([entry("t1", { state: "working", group: "active", since: 80_000, request: null })]);
  marks.settle(source);
  expect(markOf(marks, entry("t1"))?.remindedAt).toBeNull();
});

test("稍后提醒期间请求被处理：到点时直接丢掉，不回到未读", () => {
  let now = 0;
  const { marks } = open({ now: () => now, snoozeMs: 1000 });
  const { source, set } = projection();
  set([entry("t1")]);
  marks.mark("snooze", entry("t1"));
  set([entry("t1", { turn: 2, since: 500, request: null, state: "working", group: "active" })]);
  now = 1000;
  marks.settle(source);
  // Original request reappearing will not remind again: the snooze row was deleted.
  expect(markOf(marks, entry("t1"))).toEqual(NO_INBOX_MARK);
});

test("静音按终端记，终端结束后删除；同一地址上的新终端不受影响", () => {
  const { marks } = open();
  const { source, set } = projection();
  set([entry("t1")]);
  marks.mark("mute", entry("t1"));
  // New turn is still the same terminal, remains muted.
  expect(markOf(marks, entry("t1", { turn: 5 }))?.muted).toBe(true);
  expect(markOf(marks, entry("t1", { createdAt: 300 }))?.muted).toBe(false);
  // Terminal finished: core is still present, terminal is gone.
  set([]);
  marks.settle(source);
  set([entry("t1", { createdAt: 100 })]);
  expect(markOf(marks, entry("t1"))?.muted).toBe(false);
});

test("没进 Inbox 但仍 live 的终端保留标记；取消静音删除静音", () => {
  const { marks, directory } = open();
  const { source, set } = projection();
  marks.mark("mute", entry("t1"));
  set([], ["t1"]);
  marks.settle(source);
  expect(markOf(marks, entry("t1"))?.muted).toBe(true);
  marks.mark("unmute", entry("t1"));
  expect(markOf(marks, entry("t1"))?.muted).toBe(false);
  const db = new DatabaseSync(join(directory, "notifications.sqlite"));
  cleanup.push(() => db.close());
  expect(db.prepare("SELECT COUNT(*) AS n FROM inbox_marks").get()?.n).toBe(0);
});

test("run：到点自己醒来，不需要投影变化", async () => {
  const { marks } = open({ snoozeMs: 200 });
  const { source, set } = projection();
  set([entry("t1")]);
  const shutdown = new AbortController();
  const running = marks.run(source, shutdown.signal);
  cleanup.push(() => shutdown.abort());
  marks.mark("snooze", entry("t1"));
  expect(markOf(marks, entry("t1"))?.snoozedUntil).not.toBeNull();
  await expect.poll(() => markOf(marks, entry("t1"))?.remindedAt).not.toBeNull();
  shutdown.abort();
  await running;
});

test("run: a failing storage write is reported and contained instead of rejecting (SIGO-381)", async () => {
  const errors: unknown[] = [];
  const { directory, marks } = open({ snoozeMs: 60_000 });
  const failing = new InboxMarks(directory, "env", { onError: (error) => errors.push(error) });
  cleanup.push(() => failing.close());
  const { source, set } = projection();
  set([entry("t1")]);
  marks.mark("read", entry("t1"));
  const shutdown = new AbortController();
  cleanup.push(() => shutdown.abort());
  let settled = false;
  const running = failing.run(source, shutdown.signal).finally(() => {
    settled = true;
  });
  // Simulate the state directory's database failing underneath the loop (e.g. removed during teardown).
  const db = new DatabaseSync(join(directory, "notifications.sqlite"));
  cleanup.push(() => db.close());
  db.exec("DROP TABLE inbox_marks");
  set([]);
  await expect.poll(() => errors.length).toBeGreaterThan(0);
  expect(String(errors[0])).toMatch(/no such table/);
  // The loop keeps waiting for the next change and retries rather than crashing the host process.
  set([entry("t2")]);
  await expect.poll(() => errors.length).toBeGreaterThan(1);
  expect(settled).toBe(false);
  shutdown.abort();
  await expect(running).resolves.toBeUndefined();
});

test("run: close() ends the loop without touching the closed database (SIGO-381)", async () => {
  const errors: unknown[] = [];
  const directory = mkdtempSync(join(tmpdir(), "sigo-marks-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const marks = new InboxMarks(directory, "env", { onError: (error) => errors.push(error) });
  const { source, set } = projection();
  set([entry("t1")]);
  const running = marks.run(source, new AbortController().signal);
  marks.mark("snooze", entry("t1"));
  marks.close();
  marks.close();
  await expect(running).resolves.toBeUndefined();
  // Late projection changes after close no longer reach the database.
  set([]);
  marks.settle(source);
  expect(errors).toEqual([]);
});

test("run: an unexpected projection failure rejects the loop", async () => {
  const { marks } = open();
  const { source } = projection();
  const failure = new Error("Projection failed");
  source.current = () => {
    throw failure;
  };
  await expect(marks.run(source, new AbortController().signal)).rejects.toBe(failure);
});
