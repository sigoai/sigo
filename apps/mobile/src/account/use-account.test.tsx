import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, test, vi } from "vitest";

// Deleting the account against a phone's stored keys: the native key store, the Service and push are
// the platform boundaries; which keys are forgotten, and when, is under test.

const SERVICE = new URL("https://api.sigo.sh");
const keys = vi.hoisted(() => new Set<string>());
const deleteAccount = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../environment/device-key.ts", () => ({
  deviceScope: (origin: string, id: string) => `relay:${origin}|${id}`,
  loadDevice: async (scope: string) => (keys.has(scope) ? {} : undefined),
  deviceKeyEnvironments: async (origin: string) =>
    [...keys].filter((key) => key.startsWith(`relay:${origin}|`)).map((key) => key.split("|")[1]),
  deleteDevice: async (scope: string) => void keys.delete(scope),
}));
vi.mock("../environment/relay-connect.ts", () => ({ createMobileConnector: vi.fn() }));
vi.mock("../environment/relay-target.ts", () => ({ channelKey: vi.fn() }));
vi.mock("../environment/join.ts", () => ({ AccessRefused: class extends Error {} }));
vi.mock("../security/access-scopes.ts", () => ({
  authorizeMobileEnvironment: async () => undefined,
  authorizeMobileService: async () => undefined,
  clearMobileService: async () => undefined,
}));
vi.mock("../push-credential.ts", () => ({ forgetGatewayInstallation: async () => undefined }));
vi.mock("../push-notifications.ts", () => ({ unregisterAccountPush: async () => undefined }));
vi.mock("../storage/preferences-storage.ts", () => ({ lastSignInProviderStore: {} }));
vi.mock("./account-client.ts", () => ({ deleteAccount }));
vi.mock("./account-api.ts", () => ({
  accountApi: () => ({
    readSession: async () => null,
    probe: async () => ({ ok: false, reason: "unreachable" }),
  }),
}));

const { useAccount } = await import("./use-account.ts");

async function mountAccount() {
  const mounted: { account?: ReturnType<typeof useAccount> } = {};
  function Probe() {
    const account = useAccount(SERVICE);
    mounted.account = account;
    return null;
  }
  const root = createRoot();
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client: createTestQueryClient() }, createElement(Probe)),
    );
  });
  return { mounted, root };
}

beforeEach(() => {
  keys.clear();
  keys.add(`relay:${SERVICE.origin}|studio`);
  keys.add("relay:https://other.example|studio");
});

test("a deleted account takes the phone's device keys of its Service with it", async () => {
  const { mounted, root } = await mountAccount();
  await act(async () => mounted.account?.deleteAccount());
  expect([...keys]).toEqual(["relay:https://other.example|studio"]);
  await act(async () => root.unmount());
});

test("a deletion the Service refused keeps the keys", async () => {
  deleteAccount.mockRejectedValueOnce(new Error("Network request failed"));
  const { mounted, root } = await mountAccount();
  await act(async () => {
    await expect(mounted.account?.deleteAccount()).rejects.toThrow("Network request failed");
  });
  expect(keys.size).toBe(2);
  await act(async () => root.unmount());
});
