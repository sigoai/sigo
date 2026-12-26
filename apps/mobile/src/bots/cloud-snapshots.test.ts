import { encryptE2eJson, generateSnapshotKey } from "@sigo/cloud-environments/contract";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  abort: new AbortController(),
  key: undefined as string | undefined,
  fetchBotPresenceSnapshot: vi.fn(),
}));

vi.mock("../account/account-client.ts", () => ({
  readBearer: async () => "bearer-token",
}));

vi.mock("../security/access-scopes.ts", () => ({
  mobileAccess: {
    lease: () => ({ signal: mocks.abort.signal }),
  },
  loadMobileSnapshotKey: async () => mocks.key,
  saveMobileSnapshotKey: async () => undefined,
}));

vi.mock("@sigo/cloud-environments/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sigo/cloud-environments/client")>()),
  fetchBotPresenceSnapshot: mocks.fetchBotPresenceSnapshot,
}));

const { fetchMobileDecryptedPresence } = await import("./cloud-snapshots.ts");

const service = new URL("https://sigo.example");

afterEach(() => {
  mocks.fetchBotPresenceSnapshot.mockReset();
  mocks.key = undefined;
});

describe("fetchMobileDecryptedPresence", () => {
  it("keeps queuedCount and quotaExhausted with null plaintext when decrypt fails", async () => {
    mocks.key = generateSnapshotKey().keyBase64Url;
    const otherKey = generateSnapshotKey().keyBase64Url;
    mocks.fetchBotPresenceSnapshot.mockResolvedValue({
      environmentId: "env-1",
      snapshotSeq: 3,
      queuedCount: 5,
      quotaExhausted: true,
      updatedAt: 1_765_000_000_000,
      ciphertext: await encryptE2eJson({
        keyBase64Url: otherKey,
        aad: "wrong-aad",
        payload: { bots: [] },
      }),
    });

    await expect(fetchMobileDecryptedPresence(service, "env-1")).resolves.toEqual({
      queuedCount: 5,
      quotaExhausted: true,
      plaintext: null,
    });
  });

  it("proves with the stored key that this phone is trusted", async () => {
    mocks.key = generateSnapshotKey().keyBase64Url;
    mocks.fetchBotPresenceSnapshot.mockResolvedValue(null);
    await fetchMobileDecryptedPresence(service, "env-1");
    expect(mocks.fetchBotPresenceSnapshot).toHaveBeenCalledWith(
      { serviceOrigin: service.origin, bearerToken: "bearer-token" },
      "env-1",
      mocks.key,
    );
  });

  it("returns null when Relay has no presence snapshot", async () => {
    mocks.fetchBotPresenceSnapshot.mockResolvedValue(null);
    await expect(fetchMobileDecryptedPresence(service, "env-1")).resolves.toBeNull();
  });
});
