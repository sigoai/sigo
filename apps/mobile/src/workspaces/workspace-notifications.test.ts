import { pushAssociatedData, type PushContent } from "@sigo/notifications/contract";
import { beforeEach, expect, it, vi } from "vitest";

import { clearStaleWorkspacePresented, dismissReadTask } from "./workspace-notifications.ts";

const os = vi.hoisted(() => ({
  dismiss: vi.fn(),
  presented: vi.fn(),
}));
vi.mock("expo-notifications", () => ({
  getPresentedNotificationsAsync: os.presented,
  dismissNotificationAsync: os.dismiss,
}));
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 2,
  getItemAsync: (key: string) => Promise.resolve(localStorage.getItem(key)),
}));
vi.mock("expo-task-manager", () => ({ defineTask: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../account/account-client.ts", () => ({}));
vi.mock("../environment/relay.ts", () => ({}));
vi.mock("../live-activity-key.ts", () => ({}));
vi.mock("../push-credential.ts", () => ({}));
vi.mock("../settings/preferences.ts", () => ({}));
vi.mock("expo-crypto", () => ({
  AESSealedData: {
    fromCombined: (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
  },
  AESEncryptionKey: {
    import: (key: string) =>
      crypto.subtle.importKey(
        "raw",
        Uint8Array.from(atob(key), (c) => c.charCodeAt(0)),
        "AES-GCM",
        false,
        ["decrypt"],
      ),
  },
  aesDecryptAsync: (
    bytes: Uint8Array,
    key: CryptoKey,
    { additionalData }: { additionalData: Uint8Array<ArrayBuffer> },
  ) =>
    crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData },
      key,
      bytes.slice(12),
    ),
}));

const service = new URL("https://sigo.example");
const device = crypto.randomUUID();

beforeEach(async () => {
  os.dismiss.mockClear();
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  localStorage.setItem("sigo.account-push-device", device);
  localStorage.setItem(
    "sigo.push-key." + device,
    btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", key)))),
  );
  async function notification(identifier: string, workspaceId: string, origin = service.origin) {
    const content: PushContent = {
      state: "blocked",
      deliveryId: crypto.randomUUID(),
      title: "Mei in PAY-41",
      message: "@Leen check this",
      request: null,
      tail: [],
      thread: "thread",
      collapse: "thread",
      workspace: {
        service: origin,
        workspaceId,
        taskId: identifier,
        commentId: "comment",
        reason: "mention",
        through: 8,
      },
    };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(pushAssociatedData(device)) },
      key,
      new TextEncoder().encode(JSON.stringify(content)),
    );
    const sealed = btoa(String.fromCharCode(...iv, ...new Uint8Array(data)));
    return { request: { identifier, content: { data: { registration: device, sealed } } } };
  }
  os.presented.mockResolvedValue(
    await Promise.all([
      notification("stale", "pay"),
      notification("live", "pay"),
      notification("truncated", "limited"),
      notification("other", "pay", "https://other.example"),
    ]),
  );
});

it("clears only absent Tasks from a fresh complete Inbox and leaves everything on an unavailable Inbox", async () => {
  await clearStaleWorkspacePresented(service, undefined);
  expect(os.dismiss).not.toHaveBeenCalled();
  const workspace = { id: "pay", name: "Payments", color: "tile-1" as const };
  const item = {
    workspace,
    subject: { kind: "task" as const, id: "live", key: "PAY-1", title: "Pay" },
    reason: "mention" as const,
    commentId: "comment",
    actorName: "Mei",
    via: null,
    excerpt: "Check",
    at: 1,
    since: 1,
  };
  await clearStaleWorkspacePresented(service, {
    items: [],
    notifications: [],
    waiting: [
      { workspace, total: 1, items: [item] },
      { workspace: { ...workspace, id: "limited" }, total: 2, items: [item] },
    ],
  });
  expect(os.dismiss.mock.calls).toEqual([["stale"]]);
});

it("leaves a newer alert in place until the phone has shown its comment", async () => {
  await dismissReadTask(service, "pay", "live", 7);
  expect(os.dismiss).not.toHaveBeenCalled();
  await dismissReadTask(service, "pay", "live", 8);
  expect(os.dismiss.mock.calls).toEqual([["live"]]);
});
