import { ChannelPendingTrust } from "@sigo/relay/channel-client";
import { beforeEach, expect, test, vi } from "vitest";

// Sign-out against a phone's stored keys: the native key store, the Account API and the channel are
// the platform boundaries; which computers are asked, named and forgotten is under test.

const SERVICE = new URL("https://api.sigo.sh");
const keys = vi.hoisted(() => new Set<string>());
const directory = vi.hoisted(() => ({ read: vi.fn() }));
const connect = vi.hoisted(() => vi.fn());
const endDeviceTrust = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("./device-key.ts", () => ({
  deviceScope: (origin: string, id: string) => `relay:${origin}|${id}`,
  loadDevice: async (scope: string) => (keys.has(scope) ? {} : undefined),
  deviceKeyEnvironments: async (origin: string) =>
    [...keys].filter((key) => key.startsWith(`relay:${origin}|`)).map((key) => key.split("|")[1]),
  deleteDevice: async (scope: string) => void keys.delete(scope),
}));
vi.mock("../account/account-api.ts", async () => {
  const { AccountSessionExpired } =
    await vi.importActual<typeof import("@sigo/accounts/client")>("@sigo/accounts/client");
  return { AccountSessionExpired, accountApi: () => ({ readEnvironments: directory.read }) };
});
vi.mock("../security/access-scopes.ts", () => ({
  authorizeMobileEnvironment: async () => undefined,
}));
vi.mock("./relay-target.ts", () => ({ channelKey: (_: URL, id: string) => id }));
vi.mock("./relay-connect.ts", () => ({
  createMobileConnector: (_: unknown, speculative: ReadonlySet<string>) => (id: string) =>
    connect(id, speculative.has(id)),
}));
vi.mock("@sigo/daemon-protocol", async (original) => ({
  ...(await original<typeof import("@sigo/daemon-protocol")>()),
  createDaemonRpcClient: () => ({ dispose: () => undefined }),
}));
vi.mock("@sigo/environment/client", async () => {
  const actual = await vi.importActual<typeof import("@sigo/environment/client")>(
    "@sigo/environment/client",
  );
  return { endTrustOnComputers: actual.endTrustOnComputers, endDeviceTrust };
});

const { AccountSessionExpired } = await import("../account/account-api.ts");
const { AccessRefused } = await import("./join.ts");
const { endMobileTrust } = await import("./sign-out-trust.ts");

const scope = (id: string) => `relay:${SERVICE.origin}|${id}`;

beforeEach(() => {
  keys.clear();
  vi.clearAllMocks();
  connect.mockResolvedValue({ session: { close: () => undefined } });
});

test("revokes on reachable computers, names the others, and deletes keys only when asked", async () => {
  for (const id of ["studio", "laptop", "server"]) keys.add(scope(id));
  directory.read.mockResolvedValue({
    environments: [
      { id: "studio", name: "Studio", online: true },
      { id: "laptop", name: "Laptop", online: false },
      { id: "server", name: "Server", online: true },
      { id: "never-opened", name: "Never opened", online: true },
    ],
  });
  connect.mockImplementation(async (id: string) => {
    if (id === "server") throw new Error("connection lost");
    return { session: { close: () => undefined } };
  });
  const ended = await endMobileTrust(SERVICE, [], []);
  expect(ended.unreached).toEqual(["Laptop", "Server"]);
  expect(endDeviceTrust).toHaveBeenCalledTimes(1);
  // Both channels only use an existing key, so signing out never enrolls the phone.
  expect(connect.mock.calls).toEqual([
    ["studio", true],
    ["server", true],
  ]);
  expect(keys.size).toBe(3);
  await ended.deleteKeys();
  expect(keys.size).toBe(0);
});

test("a computer that never approved or already revoked this phone needs no notice", async () => {
  for (const id of ["pending", "revoked"]) keys.add(scope(id));
  directory.read.mockResolvedValue({
    environments: [
      { id: "pending", name: "Pending", online: true },
      { id: "revoked", name: "Revoked", online: true },
    ],
  });
  connect.mockImplementation(async (id: string) => {
    throw id === "pending" ? new ChannelPendingTrust() : new AccessRefused("device_revoked");
  });
  expect((await endMobileTrust(SERVICE, [], [])).unreached).toEqual([]);
});

test("an expired session still signs out: known computers are named and their keys deleted", async () => {
  keys.add(scope("studio"));
  directory.read.mockRejectedValue(new AccountSessionExpired());
  const ended = await endMobileTrust(SERVICE, [{ id: "studio", name: "Studio", online: true }], []);
  expect(ended.unreached).toEqual(["Studio"]);
  expect(connect).not.toHaveBeenCalled();
  await ended.deleteKeys();
  expect(keys.size).toBe(0);
});

test("an expired session without a cached list still deletes every key of this Service", async () => {
  for (const id of ["studio", "laptop"]) keys.add(scope(id));
  const elsewhere = "relay:https://other.example|studio";
  keys.add(elsewhere);
  directory.read.mockRejectedValue(new AccountSessionExpired());
  const ended = await endMobileTrust(SERVICE, [], []);
  expect(ended.unreached).toEqual(["your computers"]);
  await ended.deleteKeys();
  expect([...keys]).toEqual([elsewhere]);
});

test("the key of a computer that left the account is deleted too", async () => {
  for (const id of ["studio", "removed"]) keys.add(scope(id));
  directory.read.mockResolvedValue({
    environments: [{ id: "studio", name: "Studio", online: true }],
  });
  const ended = await endMobileTrust(SERVICE, [], []);
  expect(ended.unreached).toEqual([]);
  await ended.deleteKeys();
  expect(keys.size).toBe(0);
});

test("keys of accounts that stay on this phone are not touched", async () => {
  for (const id of ["studio", "at-work"]) keys.add(scope(id));
  directory.read.mockResolvedValue({
    environments: [{ id: "studio", name: "Studio", online: true }],
  });
  const ended = await endMobileTrust(SERVICE, [], ["at-work"]);
  await ended.deleteKeys();
  expect([...keys]).toEqual([scope("at-work")]);
});

test("a failed computer list stops the sign-out, so it can be retried", async () => {
  directory.read.mockRejectedValue(new Error("Network request failed"));
  await expect(endMobileTrust(SERVICE, [], [])).rejects.toThrow("Network request failed");
});
