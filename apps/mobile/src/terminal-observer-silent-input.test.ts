import { MAX_TERMINAL_INPUT_CHUNK_BYTES } from "@sigo/terminals/contract";
import { beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ currentState: "active" }));
vi.mock("react-native", () => ({ AppState: app }));
vi.mock("expo", () => ({ requireNativeView: () => "NativeTerminal" }));
vi.mock("./terminal-observer-surface.ts", () => ({ writable: () => true }));

import { createKeyQueue } from "./terminal-observer-key-queue.ts";

const link = { href: "sigo://workbench/computers/env/terminals/core/t1" };

function keyQueue(overrides: Record<string, unknown> = {}) {
  const setOperationError = vi.fn();
  const push = vi.fn();
  const queue = createKeyQueue({
    viewer: { current: undefined },
    resumeState: { current: { href: link.href, cursor: undefined, queue: { push } } },
    clipboard: { current: undefined },
    heldText: { current: "" },
    link,
    terminalTakesKeys: true,
    active: true,
    visible: true,
    identityMismatch: false,
    readingText: false,
    inputBlocked: true,
    setLost: vi.fn(),
    setOtherInput: vi.fn(),
    setOperationError,
    takeControl: vi.fn(async () => true),
    runCommand: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as Parameters<typeof createKeyQueue>[0]);
  return { queue, setOperationError, push };
}

beforeEach(() => {
  app.currentState = "active";
});

it("says that a key was not sent when the reconnecting terminal cannot hold it", () => {
  const { queue, setOperationError, push } = keyQueue();
  queue.sendKeys("YQ==");
  expect(push).not.toHaveBeenCalled();
  expect(setOperationError).toHaveBeenCalledWith(
    "Still connecting to the terminal. That key was not sent.",
  );
});

it("holds the key without a message once the stream can resume", () => {
  const push = vi.fn();
  const { queue, setOperationError } = keyQueue({
    resumeState: { current: { href: link.href, cursor: { revision: 1 }, queue: { push } } },
  });
  queue.sendKeys("YQ==");
  expect(push).toHaveBeenCalledTimes(1);
  expect(setOperationError).not.toHaveBeenCalled();
});

it("keeps a complete UTF-8 key event when the previous write is still pending", () => {
  const connection = {
    signal: new AbortController().signal,
    firstFrameReceived: true,
    pending: "send",
  };
  const { queue, setOperationError } = keyQueue({
    inputBlocked: false,
    viewer: { current: connection },
  });
  const bytes = new TextEncoder().encode("中文".repeat(500));
  queue.sendKeys(btoa(String.fromCharCode(...bytes)));
  expect(connection).toMatchObject({ keys: Array.from(bytes) });
  expect(setOperationError).not.toHaveBeenCalled();
});

it("reports a full input buffer without sending the first bytes of a new key event", () => {
  const keys = Array<number>(MAX_TERMINAL_INPUT_CHUNK_BYTES - 1).fill(65);
  const connection = {
    signal: new AbortController().signal,
    firstFrameReceived: true,
    pending: "send",
    keys,
  };
  const { queue, setOperationError } = keyQueue({
    inputBlocked: false,
    viewer: { current: connection },
  });
  queue.sendKeys(btoa("ab"));
  expect(connection.keys).toHaveLength(MAX_TERMINAL_INPUT_CHUNK_BYTES - 1);
  expect(setOperationError).toHaveBeenCalledWith(expect.stringContaining("not sent"));
});

/** A terminal in control: every command gets there at once. */
function connected() {
  const sent: string[] = [];
  const runCommand = vi.fn(async ({ bytes }: { bytes: Uint8Array }) => {
    sent.push(new TextDecoder().decode(bytes));
  });
  const { queue } = keyQueue({
    viewer: { current: { firstFrameReceived: true, signal: new AbortController().signal } },
    inputBlocked: false,
    runCommand,
  });
  return { queue, sent };
}

it("sends a line that waited in one piece with the Enter that ends it", () => {
  const { queue, sent } = connected();
  queue.sendKeys(btoa("g"));
  for (const text of ["i", "t", " ", "你好"]) queue.holdInput({ kind: "typed", text });
  queue.holdInput({ kind: "deleted", text: "好" });
  expect(sent).toEqual(["g"]);
  queue.sendKeys(btoa("\r"));
  expect(sent).toEqual(["g", "it 你\r"]);
});

it("sends what waited in front of a key of the key bar, and only once", () => {
  const { queue, sent } = connected();
  queue.holdInput({ kind: "typed", text: "git st" });
  queue.sendPanelKeys([0x09]);
  queue.holdInput({ kind: "release", text: "" });
  expect(sent).toEqual(["git st\t"]);
});

it("asks the program to delete a character that is no longer here", () => {
  const { queue, sent } = connected();
  queue.holdInput({ kind: "typed", text: "a" });
  queue.sendPanelKeys([0x09]);
  queue.holdInput({ kind: "deleted", text: "a" });
  expect(sent).toEqual(["a\t", "\u007f"]);
});

it("sends what waited before Chat takes the place of the terminal", async () => {
  const { queue, sent } = connected();
  queue.holdInput({ kind: "typed", text: "git st" });
  await queue.finishHeld();
  await queue.finishHeld();
  expect(sent).toEqual(["git st"]);
});
