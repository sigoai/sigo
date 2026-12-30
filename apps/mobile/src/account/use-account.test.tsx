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
const api = vi.hoisted(() => ({
  readSession: vi.fn(async (): Promise<unknown> => null),
  probe: vi.fn(async (): Promise<unknown> => ({ ok: false, reason: "unreachable" })),
}));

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
vi.mock("./parked-accounts.ts", () => ({ parkedAccounts: async () => [] }));
vi.mock("./switch-account.ts", () => ({
  useParkedAccounts: () => [],
  useSwitchAccount: () => ({ switchTo: vi.fn(), switching: false }),
}));
vi.mock("./account-client.ts", () => ({ deleteAccount }));
vi.mock("./service-choice.ts", () => ({ isOfficial: () => true }));
vi.mock("./account-api.ts", () => ({
  accountApi: () => api,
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

test("without the server one can still sign in, and nobody who is signed in looks signed out", async () => {
  for (const answer of [
    async () => ({ ok: false, reason: "unreachable" }),
    async () => ({ ok: false, reason: "not_sigo" }),
    async () => Promise.reject(new Error("Network request failed")),
  ]) {
    api.probe.mockImplementationOnce(answer);
    const signedOut = await mountAccount();
    await vi.waitFor(() =>
      expect(signedOut.mounted.account?.state).toEqual({
        kind: "signed_out",
        providers: ["apple", "github", "google"],
        problem: { ok: false, reason: "unreachable" },
      }),
    );
    await act(async () => signedOut.root.unmount());
  }

  api.readSession.mockRejectedValueOnce(new Error("Network request failed"));
  const signedIn = await mountAccount();
  await vi.waitFor(() => expect(signedIn.mounted.account?.state).toEqual({ kind: "unreachable" }));
  await act(async () => signedIn.root.unmount());
});
