import { expect, test, vi } from "vitest";

import { createChannelManager, topicKey } from "./channel-client.ts";

test("a retry comes somewhere in the second half of its delay", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  let attempts = 0;
  const manager = createChannelManager({
    connect() {
      attempts++;
      return Promise.reject(new Error("Host daemon restarting."));
    },
  });
  const path = "/sigo.terminals.v1.InboxService/StreamInbox";
  try {
    manager.subscribe(
      "computer",
      { key: topicKey({ path }), name: "Inbox", async *open() {} },
      () => {},
    );
    await vi.advanceTimersByTimeAsync(74);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);
  } finally {
    manager.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
