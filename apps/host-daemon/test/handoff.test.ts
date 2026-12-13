import {
  applyInboxEvent,
  diffInbox,
  type Handoff,
  type TerminalInbox,
} from "@sigo/terminals/contract";
import { HandoffTracker, type ResolveHandoffTitle } from "@sigo/terminals/server";
import { afterEach, expect, test, vi } from "vitest";

// Handoff (ADR-0007): only create a handoff entry after focus dwells > 30s before leaving (screen lock / idle); a quick glance does not count;
// entry disappears upon returning to the computer, opening the terminal on another device, or after 2 hours. Timing and host replays follow the computer clock.

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const T0 = Date.parse("2026-11-26T09:00:00Z");
const t7 = { coreId: "core", address: "t7" };
const t8 = { coreId: "core", address: "t8" };

const trackers: HandoffTracker[] = [];
afterEach(() => {
  for (const tracker of trackers.splice(0)) tracker.close();
  vi.useRealTimers();
});

function tracker(titles: Record<string, string> = { t7: "SIGO-13 收尾", t8: "日志" }) {
  const resolve: ResolveHandoffTitle = (target) => Promise.resolve(titles[target.address]);
  const created = new HandoffTracker("mac", resolve);
  trackers.push(created);
  return created;
}

/** Wait for the terminal title lookup Promise to settle. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("焦点停留 30 秒以上后锁屏：产生指向同一终端的接力，2 小时后到期", async () => {
  vi.useFakeTimers({ now: T0, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const handoff = tracker();
  const changes = vi.fn();
  handoff.subscribe(changes);
  handoff.focus(t7, T0);
  handoff.presence(true, T0 + 45 * SECOND);
  await settle();
  expect(handoff.current()).toEqual({
    reference: { environmentId: "mac", coreId: "core", address: "t7" },
    title: "SIGO-13 收尾",
    leftAt: T0 + 45 * SECOND,
    expiresAt: T0 + 45 * SECOND + 2 * HOUR,
  } satisfies Handoff);
  expect(changes).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2 * HOUR + 45 * SECOND - 1);
  expect(handoff.current()).toBeDefined();
  vi.advanceTimersByTime(1);
  expect(handoff.current()).toBeUndefined();
  expect(changes).toHaveBeenCalledTimes(2);
});

test("只扫一眼（停留不到 30 秒）就锁屏：没有接力", async () => {
  const handoff = tracker();
  handoff.focus(t7, T0);
  handoff.focus(t8, T0 + 60 * SECOND);
  handoff.presence(true, T0 + 60 * SECOND + 29 * SECOND);
  await settle();
  expect(handoff.current()).toBeUndefined();
});

test("没有聚焦任何终端（关了窗口、在设置页）时离开：没有接力", async () => {
  const handoff = tracker();
  handoff.focus(t7, T0);
  handoff.focus(null, T0 + 60 * SECOND);
  handoff.presence(true, Date.now());
  await settle();
  expect(handoff.current()).toBeUndefined();
});

test("回到电脑后接力消失；之后再离开按当前焦点重新算", async () => {
  const now = Date.now();
  const handoff = tracker();
  handoff.focus(t7, now - 60 * SECOND);
  handoff.presence(true, now);
  await vi.waitFor(() => expect(handoff.current()?.reference.address).toBe("t7"));
  handoff.presence(false, now + 5 * SECOND);
  expect(handoff.current()).toBeUndefined();
  handoff.focus(t8, now + 6 * SECOND);
  handoff.presence(true, now + 10 * SECOND);
  await settle();
  expect(handoff.current()).toBeUndefined();
});

test("有设备打开了接力指向的终端：消失；打开别的终端不影响", async () => {
  const now = Date.now();
  const handoff = tracker();
  handoff.focus(t7, now - 60 * SECOND);
  handoff.presence(true, now);
  await vi.waitFor(() => expect(handoff.current()).toBeDefined());
  handoff.opened(t8);
  expect(handoff.current()?.reference.address).toBe("t7");
  handoff.opened(t7);
  expect(handoff.current()).toBeUndefined();
});

test("离开时终端已结束（查不到名字）：没有接力", async () => {
  const now = Date.now();
  const handoff = tracker({});
  handoff.focus(t7, now - 60 * SECOND);
  handoff.presence(true, now);
  await settle();
  expect(handoff.current()).toBeUndefined();
});

test("锁屏后又空闲（重复离开）不改离开时间", async () => {
  const now = Date.now();
  const handoff = tracker();
  handoff.focus(t7, now - 60 * SECOND);
  handoff.presence(true, now);
  await vi.waitFor(() => expect(handoff.current()).toBeDefined());
  handoff.presence(true, now + 5 * 60 * SECOND);
  expect(handoff.current()?.leftAt).toBe(now);
});

test("reports the same handoff after a Host daemon restart and omits expired handoffs", async () => {
  const now = Date.now();
  const replayed = tracker();
  replayed.focus(t7, now - HOUR);
  replayed.presence(true, now - HOUR + 40 * SECOND);
  await vi.waitFor(() => expect(replayed.current()?.leftAt).toBe(now - HOUR + 40 * SECOND));

  const stale = tracker();
  stale.focus(t7, now - 3 * HOUR);
  stale.presence(true, now - 3 * HOUR + 40 * SECOND);
  await settle();
  expect(stale.current()).toBeUndefined();
});

test("Inbox 来源带上接力；接力变化时 Inbox 流发新快照，客户端快照里拿到接力", async () => {
  const now = Date.now();
  const handoff = tracker();
  const base: TerminalInbox = { entries: [], fallback: [] };
  const listeners = new Set<() => void>();
  const source = handoff.attach({
    current: () => ({ inbox: base }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const notified = vi.fn();
  source.subscribe(notified);
  const before = source.current()?.inbox;
  expect(before?.handoff).toBeUndefined();

  handoff.focus(t7, now - 60 * SECOND);
  handoff.presence(true, now);
  await vi.waitFor(() => expect(notified).toHaveBeenCalled());
  const after = source.current()?.inbox;
  expect(after?.handoff?.title).toBe("SIGO-13 收尾");
  if (!before || !after) throw new Error("missing inbox");

  const events = diffInbox(before, after);
  expect(events).toEqual([{ kind: "snapshot", inbox: after }]);
  const client = events.reduce(applyInboxEvent, before);
  expect(client.handoff?.reference).toEqual({
    environmentId: "mac",
    coreId: "core",
    address: "t7",
  });
  // No redundant events when handoff is unchanged; entry deltas preserve handoff.
  expect(diffInbox(after, after)).toEqual([]);
  const removed = applyInboxEvent(client, {
    kind: "removed",
    reference: client.handoff!.reference,
  });
  expect(removed.handoff).toEqual(client.handoff);
});
