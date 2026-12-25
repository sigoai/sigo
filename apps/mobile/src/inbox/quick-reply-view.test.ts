import { expect, test } from "vitest";

import { agentNow, ago, describeInput, handlerName, staleCopy } from "./quick-reply-view.ts";

const NOW = Date.parse("2026-11-26T12:00:00Z");

test("stale request copy shows handler device and time when known, or fallback when unknown", () => {
  const handled = {
    status: "handled" as const,
    agent: { state: "idle" as const, title: "SIGO-13 wrap-up", since: NOW - 60_000 },
    handler: {
      holder: { kind: "device" as const, name: "Ada's iPhone" },
      at: NOW - 6 * 60_000,
      input: { kind: "key" as const, key: "2" as const },
    },
  };
  expect(handlerName(handled.handler.holder, "MacBook Pro")).toBe("Ada's iPhone");
  expect(handlerName({ kind: "computer" }, "MacBook Pro")).toBe("MacBook Pro");
  expect(handlerName({ kind: "device", name: null }, "MacBook Pro")).toBe("Another device");
  expect(ago(NOW, NOW)).toBe("just now");
  expect(ago(NOW - 59_000, NOW)).toBe("just now");
  expect(ago(NOW - 60_000, NOW)).toBe("1 min ago");
  expect(ago(handled.handler.at, NOW)).toBe("6 min ago");
  expect(ago(NOW - 2 * 3_600_000, NOW)).toBe("2 hr ago");
  expect(ago(NOW - 10_000, NOW)).toBe("just now");
  expect(describeInput(handled.handler.input)).toBe("Press 2");
  expect(describeInput({ kind: "key", key: "enter" })).toBe("Enter");
  expect(describeInput({ kind: "text", text: "wait a bit" })).toBe("wait a bit");
  expect(describeInput(null)).toBe("Typed in terminal");
  expect(staleCopy(handled, "MacBook Pro")).toMatchObject({
    title: "Stale request",
    body: expect.stringContaining("Someone replied on MacBook Pro"),
    canOpen: true,
  });
  expect(staleCopy({ ...handled, handler: null }, null).body).toContain(
    "already handled elsewhere",
  );
  expect(agentNow(handled.agent)).toEqual({ text: "Agent is idle now", group: "idle" });
  expect(agentNow({ ...handled.agent, state: "in_progress" })).toEqual({
    text: "Agent is in progress now",
    group: "active",
  });
  expect(agentNow(null)).toEqual({ text: "Terminal has ended", group: null });
  expect(
    staleCopy({ status: "terminal_unavailable", agent: null, handler: null }, null).canOpen,
  ).toBe(false);
});
