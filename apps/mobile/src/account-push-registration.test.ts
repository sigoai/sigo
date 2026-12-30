import { accountPushDevicePath, pushInstallationPath } from "@sigo/notifications/contract";
import { afterEach, expect, test, vi } from "vitest";

import { forgetGatewayInstallation } from "./push-credential.ts";
import { registerAccountPush, unregisterAccountPush } from "./push-notifications.ts";

const official = new URL("https://api.sigo.sh");
const custom = new URL("https://team.example");
const credential = "c".repeat(43);
const token = "ExpoPushToken[phone]";
const key = btoa("k".repeat(32));

vi.mock("./account/service-choice.ts", () => ({
  officialService: new URL("https://api.sigo.sh"),
  isOfficial: (service: URL) => service.origin === "https://api.sigo.sh",
}));
vi.mock("./account/account-client.ts", () => ({ readBearer: async () => "account-session" }));
vi.mock("./environment/relay.ts", () => ({}));
vi.mock("./live-activity-key.ts", () => ({ liveActivityKey: async () => undefined }));
vi.mock("./settings/preferences.ts", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-task-manager", () => ({ defineTask: vi.fn() }));
vi.mock("expo-notifications", () => ({
  getPermissionsAsync: async () => ({ granted: true }),
  getExpoPushTokenAsync: async () => ({ data: token }),
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => crypto.randomUUID(),
  getRandomBytesAsync: async (length: number) => crypto.getRandomValues(new Uint8Array(length)),
  AESEncryptionKey: { generate: async () => ({ encoded: async () => key }) },
}));
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 2,
  getItemAsync: async (name: string) => localStorage.getItem(name),
  setItemAsync: async (name: string, value: string) => localStorage.setItem(name, value),
  deleteItemAsync: async (name: string) => localStorage.removeItem(name),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

test("a self-hosted Account gets its own gateway credential and revokes the installation on sign-out", async () => {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (url: URL, options: RequestInit) => {
    requests.push(new Request(url, options));
    return Response.json({ credential });
  });
  expect(await registerAccountPush(custom)).toBe("enabled");
  await unregisterAccountPush(custom);
  await forgetGatewayInstallation(custom);
  const [issue, register, unregister, revoke] = requests;
  const installation = localStorage.getItem("sigo.push-installation")!;
  const device = localStorage.getItem("sigo.account-push-device")!;
  expect(issue?.url).toBe(
    new URL(pushInstallationPath(installation, "credentials"), official).href,
  );
  expect(await issue?.json()).toEqual({ registration: device, token, platform: "ios" });
  const secret = issue?.headers.get("Authorization");
  expect(secret).toMatch(/^Bearer [a-zA-Z0-9_-]{43}$/);
  expect(register?.url).toBe(new URL(accountPushDevicePath(device), custom).href);
  expect(register?.headers.get("Authorization")).toBe("Bearer account-session");
  expect(await register?.json()).toEqual({
    token,
    platform: "ios",
    encryptionKey: key,
    development: true,
    gatewayCredential: { gateway: official.origin, credential },
  });
  expect(unregister?.method).toBe("DELETE");
  expect(revoke?.url).toBe(new URL(pushInstallationPath(installation), official).href);
  expect(revoke?.headers.get("Authorization")).toBe(secret);
  expect(revoke?.method).toBe("DELETE");
});

test("official Accounts register directly and a failed gateway issuance preserves the existing route", async () => {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (url: URL, options: RequestInit) => {
    requests.push(new Request(url, options));
    return new Response(null, { status: options.method === "POST" ? 429 : 200 });
  });
  expect(await registerAccountPush(official)).toBe("enabled");
  expect(await registerAccountPush(custom)).toBe("denied");
  expect(requests.map((request) => request.method)).toEqual(["PUT", "POST"]);
  expect(await requests[0]?.json()).not.toHaveProperty("gatewayCredential");
});
