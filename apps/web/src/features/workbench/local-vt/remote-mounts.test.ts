import { expect, test } from "vitest";

import { RemoteMountPolicy } from "./remote-mounts.ts";

// Mount policy for remote environments (ADR-0028 "Mount policy", SIGO-293): keep all terminals in the current Space mounted, plus 8 most recently viewed.
// Traffic limits are enforced by Host daemon (budget records on the data channel, covered in `crates/sigo-daemon` tests); the policy no longer unmounts by traffic.

function setup(options: { recent?: number } = {}) {
  const policy = new RemoteMountPolicy(options);
  const changes: string[] = [];
  const leases = new Map<string, ReturnType<RemoteMountPolicy["lease"]>>();
  function lease(address: string) {
    const created = policy.lease(address, (mounted) =>
      changes.push(`${address}:${mounted ? "on" : "off"}`),
    );
    leases.set(address, created);
    return created;
  }
  return {
    policy,
    changes,
    lease,
    get: (address: string) => leases.get(address),
  };
}

test("当前 Space 的终端全挂；不在当前 Space、也没看过的不挂", () => {
  const { policy, lease } = setup();
  const a = lease("a");
  const b = lease("b");
  const c = lease("c");
  expect([a.mounted, b.mounted, c.mounted]).toEqual([false, false, false]);
  policy.setSpace(new Set(["a", "b"]));
  expect([a.mounted, b.mounted, c.mounted]).toEqual([true, true, false]);
});

test("切到别的 Space 后，看过的终端按最近访问保留 8 个，更早看过的卸下", () => {
  const { policy, lease } = setup();
  const leases = Array.from({ length: 10 }, (_, index) => lease(`t${index}`));
  // Viewed t0..t9 in order.
  for (const item of leases) item.viewed();
  policy.setSpace(new Set());
  expect(leases.map((item) => item.mounted)).toEqual([
    false,
    false,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
  ]);
  // View t0 again: it becomes the most recent, evicting t2 from the 8 kept.
  leases[0]?.viewed();
  expect(leases[0]?.mounted).toBe(true);
  expect(leases[2]?.mounted).toBe(false);
});

test("正在看的终端一直挂着，不管在不在当前 Space", () => {
  const { lease } = setup();
  const shown = lease("shown");
  shown.setVisible(true);
  expect(shown.mounted).toBe(true);
});

test("挂载变化只在真正变化时通知", () => {
  const { policy, lease, changes } = setup();
  lease("a");
  policy.setSpace(new Set(["a"]));
  policy.setSpace(new Set(["a"]));
  policy.setSpace(new Set());
  expect(changes).toEqual(["a:on", "a:off"]);
});

test("同一终端多个窗格共用一份挂载判断；全部释放后不再挂", () => {
  const { policy, lease } = setup();
  const first = lease("a");
  const second = policy.lease("a", () => undefined);
  first.setVisible(true);
  expect(second.mounted).toBe(true);
  first.release();
  expect(second.mounted).toBe(true);
  second.release();
  expect(policy.snapshot().mounted).toEqual([]);
});

test("切到未挂载的终端：先挂上它，第一屏全部收齐才兑现；中途点了别处兑现 false", async () => {
  const { policy, lease } = setup();
  const a = lease("a");
  const b = lease("b");
  expect(a.mounted || b.mounted).toBe(false);
  const waiting = policy.whenReady(["a", "b"], new AbortController().signal);
  // Counts as viewed: mounted immediately.
  expect(a.mounted && b.mounted).toBe(true);
  let settled: boolean | undefined;
  void waiting.then((ready) => {
    settled = ready;
  });
  policy.screenReady("a", true);
  await Promise.resolve();
  expect(settled).toBeUndefined();
  policy.screenReady("b", true);
  expect(await waiting).toBe(true);
  // Already ready resolves immediately.
  expect(await policy.whenReady(["a"], new AbortController().signal)).toBe(true);

  policy.screenReady("a", false);
  const abort = new AbortController();
  const cancelled = policy.whenReady(["a"], abort.signal);
  abort.abort();
  expect(await cancelled).toBe(false);
});

test("a pane leased while a switch waits on its terminal is prepared on lease; later leases are not", async () => {
  const policy = new RemoteMountPolicy();
  const prepared: string[] = [];
  const abort = new AbortController();
  const waiting = policy.whenReady(["a"], abort.signal);
  policy.lease(
    "a",
    () => {},
    () => prepared.push("a"),
  );
  policy.lease(
    "b",
    () => {},
    () => prepared.push("b"),
  );
  expect(prepared).toEqual(["a"]);
  policy.screenReady("a", true);
  expect(await waiting).toBe(true);
  policy.lease(
    "a",
    () => {},
    () => prepared.push("a-after"),
  );
  expect(prepared).toEqual(["a"]);
});
