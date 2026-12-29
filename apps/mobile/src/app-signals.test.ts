import { beforeEach, expect, test, vi } from "vitest";

import { createAppSignals } from "./app-signals.ts";

const native = vi.hoisted(() => {
  type NetworkEvent = { isConnected: boolean; isInternetReachable: boolean };
  return {
    app: [] as ((state: string) => void)[],
    network: [] as ((event: NetworkEvent) => void)[],
    initialNetwork: [] as ((event: NetworkEvent) => void)[],
    keyboard: [] as (() => void)[],
    response: vi.fn(),
    remove: vi.fn(),
    probe: vi.fn(),
    foreground: vi.fn(),
  };
});

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (_: string, listener: (state: string) => void) => {
      native.app.push(listener);
      return { remove: native.remove };
    },
  },
  Keyboard: {
    isVisible: () => false,
    addListener: (_: string, listener: () => void) => {
      native.keyboard.push(listener);
      return { remove: native.remove };
    },
  },
}));

vi.mock("expo-network", () => ({
  getNetworkStateAsync: () => new Promise((resolve) => native.initialNetwork.push(resolve)),
  addNetworkStateListener: (listener: (typeof native.network)[number]) => {
    native.network.push(listener);
    return { remove: native.remove };
  },
}));
vi.mock("expo-notifications", () => ({
  addNotificationResponseReceivedListener: (listener: (response: unknown) => void) => {
    native.response.mockImplementation(listener);
    return { remove: native.remove };
  },
  clearLastNotificationResponse: vi.fn(),
  DEFAULT_ACTION_IDENTIFIER: "default",
  getLastNotificationResponse: () => null,
}));
vi.mock("./environment/relay.ts", () => ({
  probeMobileChannels: native.probe,
  setMobileChannelForeground: native.foreground,
}));
vi.mock("./notification-actions.ts", () => ({
  flushPendingMarks: vi.fn(),
  OPEN_QUICK_REPLY: "reply",
}));
vi.mock("./push-actions.ts", () => ({ isBotQuestionAction: vi.fn(), pushActionIntent: vi.fn() }));
vi.mock("./push-notifications.ts", () => ({
  CONFIRM_ACTIONS_IN_APP: true,
  decodePush: vi.fn(),
  decodeWorkspacePush: vi.fn(),
}));

const offline = { isConnected: false, isInternetReachable: false };
const online = { isConnected: true, isInternetReachable: true };

beforeEach(() => {
  native.app.length = 0;
  native.network.length = 0;
  native.initialNetwork.length = 0;
  native.keyboard.length = 0;
  native.remove.mockClear();
  native.probe.mockClear();
  native.foreground.mockClear();
});

test("isolates Mobile roots and ignores stale native callbacks and startup snapshots after reattach", async () => {
  const left = createAppSignals();
  const right = createAppSignals();
  const detach = left.attach();
  const detachRight = right.attach();
  native.app[0]?.("background");
  native.app[0]?.("active");
  native.keyboard[0]?.();
  native.network[0]?.(offline);
  expect(left.store.getState()).toMatchObject({
    keyboardVisible: true,
    foreground: { active: true, resume: 1 },
    network: { online: false, reconnectEpoch: 0 },
  });
  expect(right.store.getState()).toMatchObject({
    keyboardVisible: false,
    foreground: { active: true, resume: 0 },
    network: { online: true, reconnectEpoch: 0 },
  });

  detach();
  const detachAgain = left.attach();
  native.app[0]?.("background");
  native.initialNetwork[0]?.(offline);
  native.network[2]?.(online);
  native.initialNetwork[2]?.(offline);
  await Promise.resolve();
  expect(left.store.getState()).toMatchObject({
    foreground: { active: true, resume: 1 },
    network: { online: true, reconnectEpoch: 1 },
  });
  detachAgain();
  detachRight();
  expect(native.remove).toHaveBeenCalledTimes(15);
  expect(native.probe).toHaveBeenCalledOnce();
  expect(native.foreground.mock.calls).toEqual([[true], [true], [false], [true], [true]]);
});

test("opens a newer notification on the same Android tag while deduplicating the original tap", () => {
  const signals = createAppSignals();
  const detach = signals.attach();
  const tap = (date: number) => ({
    actionIdentifier: "default",
    notification: { date, request: { identifier: "same-task" } },
  });
  try {
    native.response(tap(1));
    expect(signals.store.getState().response).toEqual(tap(1));
    signals.store.setState({ response: undefined });
    native.response(tap(1));
    expect(signals.store.getState().response).toBeUndefined();
    native.response(tap(2));
    expect(signals.store.getState().response).toEqual(tap(2));
  } finally {
    detach();
  }
});
