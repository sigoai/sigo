import { expect, test, vi } from "vitest";

import { EnvironmentProjectionStore, type ProjectionTransport } from "./projection-store.ts";
import { EnvironmentUpdateRequired } from "./protocol-session.ts";

test("approval polling keeps the displayed request identity across channel replacements", async () => {
  const original = {
    waiting: { code: "AAAA-BBBB", expiresAt: Date.now() + 60_000 },
    environmentName: "Computer",
  };
  const replacement = {
    waiting: { code: "CCCC-DDDD", expiresAt: Date.now() + 60_000 },
    environmentName: "Computer",
  };
  let approval = original;
  const pollApproval = vi.fn<NonNullable<ProjectionTransport["pollApproval"]>>(
    async (_signal, shown) =>
      shown === original
        ? { state: "expired" }
        : { state: "pending", expiresAt: shown.waiting.expiresAt },
  );
  const store = new EnvironmentProjectionStore({
    approvalPollMs: 1,
    transport: {
      via: "relay",
      open() {
        throw new Error("Waiting for approval");
      },
      classify: () => {
        const shown = approval;
        approval = replacement;
        return { kind: "approval", approval: shown };
      },
      pollApproval,
    },
  });
  const release = store.retain();
  try {
    await vi.waitFor(() =>
      expect(pollApproval).toHaveBeenCalledWith(expect.any(AbortSignal), replacement),
    );
    expect(pollApproval).toHaveBeenNthCalledWith(1, expect.any(AbortSignal), original);
    expect(store.getSnapshot().approval?.waiting.code).toBe(replacement.waiting.code);
  } finally {
    release();
    store.dispose();
  }
});

test.each([
  { action: "update_daemon", opens: 3 },
  { action: "update_client", opens: 1 },
] as const)(
  "$action is asked again only when the computer can change",
  async ({ action, opens }) => {
    vi.useFakeTimers();
    const open = vi.fn<ProjectionTransport["open"]>(() => {
      throw new EnvironmentUpdateRequired(action);
    });
    const store = new EnvironmentProjectionStore({ transport: { via: "relay", open } });
    const release = store.retain();
    try {
      await vi.advanceTimersByTimeAsync(25_000);
      expect(open).toHaveBeenCalledTimes(opens);
      expect(store.getSnapshot().error).toMatchObject({ action });
    } finally {
      release();
      store.dispose();
      vi.useRealTimers();
    }
  },
);
