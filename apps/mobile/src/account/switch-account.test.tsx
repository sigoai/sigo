import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Several accounts on one phone (decision 0243), with the real session store, access fences and account hook. The
// Keychain, SQLite, the hardware keys, the browser and the Service's answers are the boundaries.

const SERVICE = new URL("https://api.sigo.test");
const device = vi.hoisted(() => ({
  secure: new Map<string, string>(),
  sqlite: new Map<string, string>(),
  /** Computers with a device key. */
  keys: new Set<string>(),
  openBrowser: vi.fn(),
  unlisted: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
  Platform: { OS: "ios" },
}));
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-linking", () => ({ createURL: (path: string) => `sigo://${path.slice(1)}` }));
vi.mock("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
vi.mock("expo-web-browser", () => ({ openAuthSessionAsync: device.openBrowser }));
vi.mock("expo-apple-authentication", () => ({}));
vi.mock("expo-crypto", () => ({}));
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  getItem: (key: string) => device.secure.get(key) ?? null,
  getItemAsync: async (key: string) => device.secure.get(key) ?? null,
  setItem: (key: string, value: string) => void device.secure.set(key, value),
  setItemAsync: async (key: string, value: string) => void device.secure.set(key, value),
  deleteItemAsync: async (key: string) => void device.secure.delete(key),
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getAllKeysSync: () => [...device.sqlite.keys()],
    getItemSync: (key: string) => device.sqlite.get(key) ?? null,
    setItemSync: (key: string, value: string) => void device.sqlite.set(key, value),
    removeItemSync: (key: string) => void device.sqlite.delete(key),
  },
}));
vi.mock("../storage/offline-snapshot-db.ts", () => ({
  eraseMobileOfflineSnapshots: async () => undefined,
}));
vi.mock("../environment/device-key.ts", () => ({
  deviceScope: (_origin: string, id: string) => id,
  deviceKeyEnvironments: async () => [...device.keys],
  loadDevice: async (id: string) => (device.keys.has(id) ? {} : undefined),
  deleteDevice: async (id: string) => void device.keys.delete(id),
}));
vi.mock("../environment/relay-connect.ts", () => ({ createMobileConnector: vi.fn() }));
vi.mock("../environment/relay-target.ts", () => ({ channelKey: vi.fn() }));
vi.mock("../push-credential.ts", () => ({ forgetGatewayInstallation: device.unlisted }));
vi.mock("../push-notifications.ts", () => ({ unregisterAccountPush: async () => undefined }));
vi.mock("./service-choice.ts", () => ({
  officialService: new URL("https://api.sigo.test"),
  isOfficial: () => true,
}));

const { bindMobileAccessQueries } = await import("../security/access-scopes.ts");
const { readStoredBearer } = await import("./account-client.ts");
const { parkedAccounts, parkedOwner } = await import("./parked-accounts.ts");
const { signInNextAccount } = await import("./switch-account.ts");
const { useAccount } = await import("./use-account.ts");

const cookie = (token: string) => `__Secure-better-auth.session_token=${token}; Max-Age=604800`;
const stored = (token: string, expires: string | null = null) =>
  JSON.stringify({ "__Secure-better-auth.session_token": { value: token, expires } });

let unmount: () => Promise<void>;
let account: ReturnType<typeof useAccount>;

function Home() {
  // oxlint-disable-next-line react-hooks-js/globals -- hands the hook to the test
  account = useAccount(SERVICE);
  return null;
}

const nameOf = () => (account.state.kind === "signed_in" ? account.state.name : account.state.kind);

beforeEach(async () => {
  device.secure.clear();
  device.sqlite.clear();
  device.keys.clear();
  device.unlisted.mockClear();
  // Tokens are `<account>.signature`, and the Service knows an account by its token.
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    const id = /Bearer (\w+)\./.exec(request.headers.get("authorization") ?? "")?.[1];
    if (path.endsWith("/sign-in/social"))
      return Response.json({ url: "https://github.com/login/oauth/authorize", redirect: true });
    if (path.endsWith("/get-session"))
      return Response.json(
        id
          ? {
              user: { id, name: `${id}-name`, email: `${id}@example.test` },
              session: { expiresAt: "2100-01-01T00:00:00Z" },
            }
          : null,
      );
    if (path.endsWith("/environments")) return Response.json({ environments: [], quota: 10 });
    if (path.endsWith("/sign-out")) return Response.json({ success: true });
    return new Response(null, { status: 404 });
  });
  device.openBrowser.mockReset().mockResolvedValue({
    type: "success",
    url: `sigo://auth?${new URLSearchParams({ cookie: cookie("work.signature") })}`,
  });
  device.secure.set("sigo_cookie", stored("home.signature"));
  device.keys.add("home-mac");

  const client = createTestQueryClient();
  const unbind = bindMobileAccessQueries(client);
  const root = createRoot();
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Home />
      </QueryClientProvider>,
    ),
  );
  await vi.waitUntil(() => nameOf() === "home-name");
  unmount = async () => {
    await act(async () => root.unmount());
    unbind();
    client.clear();
  };
});

afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

async function addWork() {
  const work = await signInNextAccount(SERVICE, "github");
  if (!work) throw new Error("did not sign in");
  await act(async () => account.switchTo(work));
  await vi.waitUntil(() => nameOf() === "work-name" && account.others[0]?.id === "home");
}

test("signing in with another account changes nothing before the switch", async () => {
  const work = await signInNextAccount(SERVICE, "github");
  expect(work).toMatchObject({ id: "work", name: "work-name", email: "work@example.test" });
  // The browser must not sign the first account in again on its own.
  expect(device.openBrowser.mock.lastCall?.[2]).toEqual({ preferEphemeralSession: true });
  expect(readStoredBearer(SERVICE)).toBe("home.signature");
  expect(await parkedAccounts(SERVICE)).toEqual([]);
});

test("one tap goes to the other account and back, and each keeps its session and computers", async () => {
  await addWork();
  expect(readStoredBearer(SERVICE)).toBe("work.signature");
  device.keys.add("work-mac");
  expect(await parkedOwner(SERVICE, "home-mac")).toMatchObject({ id: "home" });
  expect(await parkedOwner(SERVICE, "work-mac")).toBeUndefined();

  const [home] = account.others;
  await act(async () => account.switchTo(home!));
  await vi.waitFor(() => expect(nameOf()).toBe("home-name"));
  expect(readStoredBearer(SERVICE)).toBe("home.signature");
  await vi.waitFor(async () =>
    expect(await parkedAccounts(SERVICE)).toMatchObject([
      { id: "work", environments: ["work-mac"] },
    ]),
  );
});

test("signing out ends only the account in use, and the phone goes on with the other one", async () => {
  await addWork();
  device.keys.add("work-mac");
  await act(async () => void (await account.signOut()));
  await vi.waitFor(() => expect(nameOf()).toBe("home-name"));
  expect(readStoredBearer(SERVICE)).toBe("home.signature");
  expect([...device.keys]).toEqual(["home-mac"]);
  // The accounts of a server share its push credential, so it stays while one of them does.
  expect(device.unlisted).not.toHaveBeenCalled();
  await vi.waitFor(async () => expect(await parkedAccounts(SERVICE)).toEqual([]));
});

test("a kept account whose session has ended is not switched to, and the one in use stays", async () => {
  await addWork();
  const slot = [...device.secure.keys()].find((key) => key.endsWith("_parked_home"));
  device.secure.set(slot!, stored("home.signature", "2020-01-01T00:00:00Z"));
  const [home] = account.others;
  await act(async () => expect(account.switchTo(home!)).rejects.toThrow("has ended"));
  expect(nameOf()).toBe("work-name");
  expect(readStoredBearer(SERVICE)).toBe("work.signature");
});
