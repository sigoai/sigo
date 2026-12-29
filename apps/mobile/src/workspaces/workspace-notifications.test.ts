import {
  accountPushRegistrationSchema,
  pushAssociatedData,
  type PushContent,
} from "@sigo/notifications/contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { decodePush, registerAccountPush } from "../push-notifications.ts";
import { clearStaleWorkspacePresented, dismissReadTask } from "./workspace-notifications.ts";

const os = vi.hoisted(() => ({
  withdrawal: {} as { request?: { content: { data: unknown } } },
  platform: { OS: "ios" },
  register: vi.fn(),
  channel: vi.fn(),
  schedule: vi.fn(),
  task: undefined as ((event: { data: unknown; error: null }) => Promise<void>) | undefined,
  dismiss: vi.fn(),
  presented: vi.fn(),
  membership: [] as { request: { identifier: string; content: { data: unknown } } }[],
}));
vi.mock("expo-notifications", () => ({
  AndroidImportance: { HIGH: 6, DEFAULT: 5, LOW: 4 },
  AndroidNotificationVisibility: { PRIVATE: 2 },
  getPermissionsAsync: async () => ({ granted: true }),
  getExpoPushTokenAsync: async () => ({ data: "ExpoPushToken[phone]" }),
  setNotificationChannelAsync: os.channel,
  registerTaskAsync: os.register,
  scheduleNotificationAsync: os.schedule,
  getPresentedNotificationsAsync: os.presented,
  dismissNotificationAsync: os.dismiss,
}));
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 2,
  setItemAsync: (key: string, value: string) => Promise.resolve(localStorage.setItem(key, value)),
  getItemAsync: (key: string) => Promise.resolve(localStorage.getItem(key)),
}));
vi.mock("expo-task-manager", () => ({
  defineTask: (_name: string, task: typeof os.task) => {
    os.task = task;
  },
}));
vi.mock("react-native", () => ({ Platform: os.platform }));
vi.mock("../account/account-client.ts", () => ({ readBearer: async () => "bearer" }));
vi.mock("../environment/relay.ts", () => ({}));
vi.mock("../live-activity-key.ts", () => ({}));
vi.mock("../push-credential.ts", () => ({ gatewayCredentialFor: async () => undefined }));
vi.mock("../settings/preferences.ts", () => ({}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => crypto.randomUUID(),
  AESSealedData: {
    fromCombined: (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
  },
  AESEncryptionKey: {
    generate: async () => ({
      encoded: () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
    }),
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

afterEach(() => {
  os.platform.OS = "ios";
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  os.dismiss.mockClear();
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  localStorage.setItem("sigo.account-push-device", device);
  localStorage.setItem(
    "sigo.push-key." + device,
    btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", key)))),
  );
  async function notification(
    identifier: string,
    workspaceId: string,
    origin = service.origin,
    handled = false,
  ) {
    const content: PushContent = {
      state: handled ? "handled" : "blocked",
      deliveryId: crypto.randomUUID(),
      title: "Mei in PAY-41",
      message: handled ? null : "@Leen check this",
      request: null,
      tail: [],
      thread: "thread",
      collapse: "thread",
      workspace: {
        service: origin,
        workspaceId,
        ...(identifier === "document"
          ? { taskId: null, documentId: "live" }
          : { taskId: identifier === "bundle" ? null : identifier }),
        commentId: identifier === "bundle" ? null : "comment",
        reason: identifier === "bundle" ? "assignment" : "mention",
        through: 8,
      },
    };
    if (identifier === "invitation" || identifier === "transfer") {
      delete content.workspace;
      content.title = "Payments";
      content.message = "Mei wants you to own Payments";
      const target = { service: origin, workspaceId, workspaceName: "Payments" };
      content.membership =
        identifier === "invitation"
          ? { ...target, kind: "workspace_invitation", invitationId: "invitation" }
          : { ...target, kind: "workspace_transfer", transferId: "transfer" };
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(pushAssociatedData(device)) },
      key,
      new TextEncoder().encode(JSON.stringify(content)),
    );
    const sealed = btoa(String.fromCharCode(...iv, ...new Uint8Array(data)));
    return { request: { identifier, content: { data: { registration: device, sealed } } } };
  }
  os.withdrawal = await notification("stale", "pay", service.origin, true);
  const membership = await Promise.all([
    notification("invitation", "pay"),
    notification("transfer", "pay"),
  ]);
  os.membership = membership;
  os.presented.mockResolvedValue(
    await Promise.all([
      notification("stale", "pay"),
      notification("bundle", "pay"),
      notification("live", "pay"),
      notification("document", "pay"),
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
  expect(os.dismiss.mock.calls.flat().sort((a, b) => a.localeCompare(b))).toEqual([
    "bundle",
    "document",
    "stale",
  ]);
});

it("decodes sealed membership taps and clears resolved items from the Inbox", async () => {
  const [invitation, transfer] = os.membership;
  if (!invitation || !transfer) throw new Error("Missing notifications.");
  os.presented.mockResolvedValue(os.membership);
  expect(await decodePush(invitation.request.content.data)).toMatchObject({
    service,
    workspace: { kind: "workspace_invitation", invitationId: "invitation" },
  });
  expect(await decodePush(transfer.request.content.data)).toMatchObject({
    service,
    workspace: { kind: "workspace_transfer", transferId: "transfer" },
  });
  await clearStaleWorkspacePresented(service, {
    items: [
      {
        kind: "invitation",
        id: "invitation",
        workspace: { id: "pay", name: "Payments", color: "tile-1" },
        inviterName: "Mei",
        role: "member",
        canJoin: true,
        createdAt: 1,
        expiresAt: 2,
      },
    ],
    notifications: [],
  });
  expect(os.dismiss.mock.calls).toEqual([["transfer"]]);
});

it("dismisses only the displayed Document mention, even when a Task shares its ID", async () => {
  const subject = { kind: "document" as const, id: "live" };
  await dismissReadTask(service, "pay", subject, 8, ["other"]);
  expect(os.dismiss).not.toHaveBeenCalled();
  await dismissReadTask(service, "pay", subject, 8, ["comment"]);
  expect(os.dismiss.mock.calls).toEqual([["document"]]);
});

it("leaves a newer alert in place until the phone has shown its comment", async () => {
  await dismissReadTask(service, "pay", { kind: "task", id: "live" }, 7);
  expect(os.dismiss).not.toHaveBeenCalled();
  await dismissReadTask(service, "pay", { kind: "task", id: "live" }, 8);
  expect(os.dismiss.mock.calls).toEqual([["live"]]);
});

it("registers a phone-only Android account with its own key and enables background delivery", async () => {
  os.platform.OS = "android";
  localStorage.removeItem("sigo.account-push-device");
  const registration = vi.fn(async (_url: URL, options: RequestInit) => {
    const body = accountPushRegistrationSchema.parse(JSON.parse(String(options.body)));
    expect(body.platform).toBe("android");
    expect(body.encryptionKey).toBeTruthy();
    expect(localStorage.getItem("sigo.push-key." + _url.pathname.split("/").at(-1))).toBe(
      body.encryptionKey,
    );
    return new Response(null, { status: 200 });
  });
  vi.stubGlobal("fetch", registration);
  const results = await Promise.all([registerAccountPush(service), registerAccountPush(service)]);
  expect(results).toEqual(["enabled", "enabled"]);
  expect(registration.mock.calls[0]?.[0].pathname).toEqual(
    registration.mock.calls[1]?.[0].pathname,
  );
  expect(registration.mock.calls[0]?.[1].body).toEqual(registration.mock.calls[1]?.[1].body);
  expect(os.register).toHaveBeenCalledWith("sigo.push-decrypt");
  expect(os.channel).toHaveBeenCalledWith(
    "workspace",
    expect.objectContaining({
      lockscreenVisibility: 2,
      showBadge: false,
    }),
  );
  expect(os.channel).toHaveBeenCalledWith(
    "workspace-handled",
    expect.objectContaining({
      lockscreenVisibility: 2,
      showBadge: false,
      importance: 4,
      sound: null,
      enableVibrate: false,
    }),
  );
});

it("displays the Android sentence and silently replaces it on the same tag", async () => {
  os.platform.OS = "android";
  const task = os.task;
  if (!task) throw new Error("No background task.");
  const [{ request }] = await os.presented();
  const deliver = (envelope: unknown) =>
    task({ data: { data: { body: JSON.stringify(envelope) } }, error: null });
  await deliver(request.content.data);
  const alert = os.schedule.mock.calls[0]?.[0];
  expect(alert).toMatchObject({
    identifier: "thread",
    content: { title: "Mei in PAY-41", body: "@Leen check this", data: request.content.data },
  });
  expect(alert.content).not.toHaveProperty("categoryIdentifier");
  expect(alert.content).not.toHaveProperty("badge");
  expect(await decodePush(alert.content.data)).toMatchObject({
    task: { taskId: "stale", commentId: "comment", service: service.origin },
  });
  await deliver(os.withdrawal.request?.content.data);
  expect(os.schedule.mock.calls[1]?.[0]).toMatchObject({
    identifier: "thread",
    content: { body: "Handled elsewhere", sound: false, vibrate: [] },
    trigger: { channelId: "workspace-handled" },
  });
});
