import { beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ currentState: "active" }));
vi.mock("react-native", () => ({ AppState: app }));
vi.mock("expo", () => ({ requireNativeView: () => "NativeTerminal" }));
vi.mock("./terminal-observer-surface.ts", () => ({ writable: () => false }));

import { createKeyQueue } from "./terminal-observer-key-queue.ts";

const link = { href: "sigo://remote/t1" };

function keyQueue(overrides: Record<string, unknown> = {}) {
  const setOperationError = vi.fn();
  const push = vi.fn();
  const queue = createKeyQueue({
    viewer: { current: undefined },
    resumeState: { current: { href: link.href, cursor: undefined, queue: { push } } },
    clipboard: { current: undefined },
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
