import type { InboxRequest, StaleRequest } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { keyInput, requestKey, settledFrom } from "./chat-request.ts";

const request: InboxRequest = {
  reference: { environmentId: "e", coreId: "c", terminalId: "w1" },
  createdAt: 1,
  turn: 2,
  blockedAt: 3,
};

function stale(handler: StaleRequest["handler"], status: StaleRequest["status"] = "handled") {
  return { status, agent: null, handler } satisfies StaleRequest;
}

describe("chat request", () => {
  test("a new blocked state is a new request", () => {
    expect(requestKey(request)).toBe(requestKey({ ...request }));
    expect(requestKey({ ...request, blockedAt: 4 })).not.toBe(requestKey(request));
  });

  test("only Quick reply keys are sent", () => {
    expect(keyInput("1")).toEqual({ kind: "key", key: "1" });
    expect(keyInput("esc")).toEqual({ kind: "key", key: "esc" });
    expect(keyInput("escape")).toBeUndefined();
    expect(keyInput("tab")).toBeUndefined();
  });

  test("names who answered and what", () => {
    const at = 10;
    expect(
      settledFrom(
        stale({ holder: { kind: "device", name: "iPhone" }, at, input: { kind: "key", key: "2" } }),
        false,
      ),
    ).toEqual({ device: "iPhone", answer: { key: "2" } });
    expect(
      settledFrom(
        stale({ holder: { kind: "device", name: null }, at, input: { kind: "text", text: "go" } }),
        false,
      ),
    ).toEqual({ device: "another device", answer: { text: "go" } });
    const computer = stale({ holder: { kind: "computer" }, at, input: { kind: "key", key: "1" } });
    expect(settledFrom(computer, true)?.device).toBe("this computer");
    expect(settledFrom(computer, false)?.device).toBe("the computer");
  });

  test("input with no Sigo reply reads as answered in the terminal", () => {
    expect(settledFrom(stale(null), false)).toEqual({ device: null });
    expect(
      settledFrom(stale({ holder: { kind: "device", name: "iPad" }, at: 1, input: null }), false),
    ).toEqual({ device: null });
  });

  test("a request that was replaced or lost its terminal settles nothing", () => {
    expect(settledFrom(stale(null, "superseded"), false)).toBeUndefined();
    expect(settledFrom(stale(null, "terminal_unavailable"), false)).toBeUndefined();
  });
});
