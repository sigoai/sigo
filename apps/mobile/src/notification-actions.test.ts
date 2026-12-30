import type { NotificationResponse } from "expo-notifications";
import { beforeEach, expect, test, vi } from "vitest";

import { BOT_PUSH_ACTION, PUSH_ACTION } from "./push-actions.ts";

// Background execution for lock-screen notification actions: queued read/snooze marks when locked, and local notices when replies fail.
// Native boundaries (keychain, notifications, Relay) are mocked so only this module's queuing and fallback logic is tested.

const store = new Map<string, string>();
const listeners: ((response: NotificationResponse) => void)[] = [];

vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => void store.set(key, value)),
  deleteItemAsync: vi.fn(async (key: string) => void store.delete(key)),
}));
vi.mock("expo-notifications", () => ({
  addNotificationResponseReceivedListener: (listener: (response: NotificationResponse) => void) =>
    listeners.push(listener),
  dismissNotificationAsync: vi.fn(async () => undefined),
  getLastNotificationResponse: () => null,
  scheduleNotificationAsync: vi.fn(async () => "scheduled"),
}));
vi.mock("@sigo/bots/client", () => ({
  answerDecisionCard: vi.fn(),
}));
vi.mock("./account/parked-accounts.ts", () => ({ parkedOwner: vi.fn(async () => undefined) }));
vi.mock("./environment-api.ts", () => ({
  markInboxEntry: vi.fn(),
  replyInboxRequest: vi.fn(),
}));
vi.mock("./environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("./environment/relay.ts", () => ({ relayConnectionFor: () => ({}) }));
vi.mock("./push-notifications.ts", () => ({
  CONFIRM_ACTIONS_IN_APP: false,
  decryptPush: vi.fn(),
  findEnvelope: (data: { envelope?: unknown }) => data.envelope,
  registerPushCategories: async () => undefined,
}));

const { answerDecisionCard } = await import("@sigo/bots/client");
const { parkedOwner } = await import("./account/parked-accounts.ts");
const { markInboxEntry, replyInboxRequest } = await import("./environment-api.ts");
const { decryptPush } = await import("./push-notifications.ts");
const { scheduleNotificationAsync } = await import("expo-notifications");
const { getItemAsync } = await import("expo-secure-store");
const { flushPendingMarks, listenNotificationActions } = await import("./notification-actions.ts");

const PENDING = "sigo.push-pending-marks";

function envelope(id: string) {
  return { registration: id, sealed: id };
}

function decrypted(id: string): Awaited<ReturnType<typeof decryptPush>> {
  const reference = { environmentId: "environment", coreId: "core", address: id };
  return {
    computer: { service: new URL("https://service.test"), environmentId: "environment" },
    content: {
      state: "blocked",
      title: "agent",
      collapse: `collapse-${id}`,
      request: { reference, createdAt: 1, turn: 1, blockedAt: 1 },
    },
  } as unknown as Awaited<ReturnType<typeof decryptPush>>;
}

function respond(id: string, action: string, data: unknown = { envelope: envelope(id) }) {
  const response = {
    actionIdentifier: action,
    notification: { request: { identifier: `notification-${id}`, content: { data } } },
  } as unknown as NotificationResponse;
  for (const listener of listeners) listener(response);
}

function pending() {
  const stored = store.get(PENDING);
  return stored ? (JSON.parse(stored) as { envelope: unknown; action: string }[]) : [];
}

beforeEach(() => {
  store.clear();
  vi.mocked(answerDecisionCard).mockReset();
  vi.mocked(markInboxEntry).mockReset();
  vi.mocked(replyInboxRequest).mockReset();
  vi.mocked(decryptPush).mockReset();
  vi.mocked(scheduleNotificationAsync).mockClear();
});

listenNotificationActions();

test("补发期间新记下的已读不会被补发结束时的写回覆盖", async () => {
  store.set(PENDING, JSON.stringify([{ envelope: envelope("a"), action: "read" }]));
  vi.mocked(decryptPush).mockImplementation(async (data) =>
    decrypted((data as { registration: string }).registration),
  );
  let release = () => {};
  vi.mocked(markInboxEntry)
    .mockImplementationOnce(
      () => new Promise<never>((resolve) => (release = () => resolve(undefined as never))),
    )
    .mockRejectedValueOnce(new Error("locked"));

  const flushing = flushPendingMarks();
  await vi.waitFor(() => expect(markInboxEntry).toHaveBeenCalledTimes(1));
  // While flushing a, tapping "Mark as read" on b from the lock screen cannot send yet and gets queued.
  respond("b", PUSH_ACTION.read);
  await vi.waitFor(() => expect(markInboxEntry).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 0));
  release();
  await flushing;
  await vi.waitFor(() => expect(pending()).toEqual([{ envelope: envelope("b"), action: "read" }]));
});

test("a mark queued while the keychain is locked is sent on the next foreground flush", async () => {
  const { getItemAsync } = await import("expo-secure-store");
  vi.mocked(decryptPush).mockResolvedValue(decrypted("c"));
  vi.mocked(markInboxEntry).mockRejectedValueOnce(new Error("offline"));
  vi.mocked(getItemAsync).mockRejectedValueOnce(new Error("locked"));
  respond("c", PUSH_ACTION.read);
  await vi.waitFor(() => expect(getItemAsync).toHaveBeenCalledWith(PENDING, expect.anything()));
  await flushPendingMarks();
  expect(markInboxEntry).toHaveBeenCalledTimes(2);
  expect(pending()).toEqual([]);
});

test("a temporary keychain failure during flush preserves every pending mark", async () => {
  const marks = [
    { envelope: envelope("a"), action: "read" },
    { envelope: envelope("b"), action: "snooze" },
  ];
  store.set(PENDING, JSON.stringify(marks));
  vi.mocked(decryptPush).mockImplementation(async (data) =>
    decrypted((data as { registration: string }).registration),
  );
  vi.mocked(markInboxEntry).mockRejectedValueOnce(new Error("offline"));
  vi.mocked(getItemAsync)
    .mockResolvedValueOnce(JSON.stringify(marks))
    .mockRejectedValueOnce(new Error("locked"));

  await expect(flushPendingMarks()).rejects.toThrow("locked");
  expect(pending()).toEqual(marks);
  await flushPendingMarks();
  expect(pending()).toEqual([]);
});

test("schedules an unconfirmed local notice with placeholder title when decryption fails during reply", async () => {
  vi.mocked(decryptPush).mockRejectedValue(
    new Error("Device key for this notification was not found."),
  );
  respond("c", PUSH_ACTION.key1);
  await vi.waitFor(() => expect(scheduleNotificationAsync).toHaveBeenCalledTimes(1));
  expect(vi.mocked(scheduleNotificationAsync).mock.calls[0]?.[0]).toMatchObject({
    content: {
      title: "Sigo",
      body: "Could not confirm delivery. Tap to check this request.",
    },
    trigger: null,
  });
});

test("schedules a stale-request local notice when background reply reports the request is no longer active", async () => {
  vi.mocked(decryptPush).mockResolvedValue(decrypted("d"));
  vi.mocked(replyInboxRequest).mockResolvedValue({
    status: "handled",
    handler: null,
    agent: null,
  });
  respond("d", PUSH_ACTION.key1);
  await vi.waitFor(() => expect(scheduleNotificationAsync).toHaveBeenCalledTimes(1));
  expect(vi.mocked(scheduleNotificationAsync).mock.calls[0]?.[0]).toMatchObject({
    identifier: "collapse-d",
    content: {
      title: "agent",
      body: "Not sent: this request is stale. Tap to see who handled it.",
    },
    trigger: null,
  });
});

test("handles Bot question lock-screen quick reply and notifies cleanly when the card is expired", async () => {
  vi.mocked(decryptPush).mockResolvedValue({
    computer: { service: new URL("https://service.test"), environmentId: "env-1" },
    content: {
      deliveryId: "00000000-0000-4000-8000-000000000001",
      state: "blocked",
      title: "Iris",
      message: "#41 Safari payment button · question",
      tail: ["Also fix Chrome?"],
      thread: "bot-iris",
      request: null,
      collapse: "collapse-bot-q",
      bot: {
        environmentId: "env-1",
        botId: "bot-iris",
        botName: "Iris",
        cardId: "card-q1",
        cardVersion: 1,
        category: "question",
        options: [
          { key: "1", label: "Fix together" },
          { key: "2", label: "Ignore for now" },
        ],
      },
    },
  });
  vi.mocked(answerDecisionCard).mockResolvedValue({
    ok: false,
    reason: "expired",
  });
  respond("bot-q", BOT_PUSH_ACTION.option1);
  await vi.waitFor(() => expect(answerDecisionCard).toHaveBeenCalledTimes(1));
  expect(vi.mocked(answerDecisionCard).mock.calls[0]?.[1]).toEqual({
    botId: "bot-iris",
    cardId: "card-q1",
    expectedVersion: 1,
    answer: { kind: "option", optionKey: "1", label: "Fix together" },
    deviceLabel: "iPhone",
  });
  await vi.waitFor(() => expect(scheduleNotificationAsync).toHaveBeenCalledTimes(1));
  expect(vi.mocked(scheduleNotificationAsync).mock.calls[0]?.[0]).toMatchObject({
    identifier: "collapse-bot-q",
    content: {
      title: "Iris",
      body: "Not sent: this question has expired. Tap to open the Bot conversation.",
    },
  });
});

test("answers a lock-screen option the Bot question does not offer with a notice instead of nothing", async () => {
  vi.mocked(decryptPush).mockResolvedValue({
    computer: { service: new URL("https://service.test"), environmentId: "env-1" },
    content: {
      state: "blocked",
      title: "Iris",
      request: null,
      collapse: "collapse-bot-q",
      bot: { botId: "bot-iris", cardId: "card-q1", cardVersion: 1, category: "question" },
    },
  } as unknown as Awaited<ReturnType<typeof decryptPush>>);
  respond("bot-q", BOT_PUSH_ACTION.option2);
  await vi.waitFor(() => expect(scheduleNotificationAsync).toHaveBeenCalledTimes(1));
  expect(answerDecisionCard).not.toHaveBeenCalled();
  expect(vi.mocked(scheduleNotificationAsync).mock.calls[0]?.[0]).toMatchObject({
    identifier: "collapse-bot-q",
    content: {
      title: "Iris",
      body: "Not sent: this question has no such option. Tap to answer it in the Bot conversation.",
    },
  });
});

test("says that a lock-screen reply was not sent when the notification no longer holds a request", async () => {
  vi.mocked(decryptPush).mockResolvedValue({
    computer: { service: new URL("https://service.test"), environmentId: "env-1" },
    content: { state: "handled", title: "agent", request: null, collapse: "collapse-a" },
  } as unknown as Awaited<ReturnType<typeof decryptPush>>);
  respond("a", PUSH_ACTION.enter);
  await vi.waitFor(() => expect(scheduleNotificationAsync).toHaveBeenCalledTimes(1));
  expect(replyInboxRequest).not.toHaveBeenCalled();
  expect(vi.mocked(scheduleNotificationAsync).mock.calls[0]?.[0]).toMatchObject({
    content: { body: "Not sent: this request is stale. Tap to see who handled it." },
  });
});

test("a computer of another account gets no answer, and the notice says whose it is", async () => {
  vi.mocked(decryptPush).mockResolvedValue(decrypted("other"));
  vi.mocked(parkedOwner).mockResolvedValue({
    service: "https://service.test",
    id: "work",
    name: "acme-zio",
    email: "zio@work.example",
    environments: ["environment"],
  });
  respond("other", PUSH_ACTION.enter);
  respond("other-read", PUSH_ACTION.read);
  await vi.waitFor(() => expect(pending()).toHaveLength(1));
  await vi.waitFor(() => expect(scheduleNotificationAsync).toHaveBeenCalledTimes(1));
  expect(vi.mocked(scheduleNotificationAsync).mock.lastCall?.[0].content.body).toBe(
    "Not sent: this is for acme-zio. Tap to switch and answer.",
  );
  expect(replyInboxRequest).not.toHaveBeenCalled();
  expect(markInboxEntry).not.toHaveBeenCalled();
  vi.mocked(parkedOwner).mockResolvedValue(undefined);
});
