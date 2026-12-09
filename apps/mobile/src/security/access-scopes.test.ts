import { deleteItemAsync, setItemAsync } from "expo-secure-store";
import { expect, it, vi } from "vitest";

import {
  authorizeMobileEnvironment,
  clearMobileEnvironment,
  clearMobileService,
  loadMobileSnapshotKey,
  mobileAccess,
  saveMobileSnapshotKey,
} from "./access-scopes.ts";

const storage = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (name: string) => storage.get(name) ?? null),
  setItemAsync: vi.fn(async (name: string, value: string) => {
    storage.set(name, value);
  }),
  deleteItemAsync: vi.fn(async (name: string) => {
    storage.delete(name);
  }),
}));

it("erases only the revoked Computer across a late SecureStore write and a deletion retry", async () => {
  const victim = mobileAccess.lease({ origin: "https://a.test", environmentId: "collision" });
  const peer = mobileAccess.lease({ origin: "https://a.test", environmentId: "peer" });
  const other = mobileAccess.lease({ origin: "https://b.test", environmentId: "collision" });
  const firstKey = "A".repeat(43);
  const otherKey = "B".repeat(43);
  await saveMobileSnapshotKey(peer, firstKey);
  await saveMobileSnapshotKey(other, otherKey);

  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  vi.mocked(setItemAsync).mockImplementationOnce(async (name, value) => {
    started.resolve();
    await pending.promise;
    storage.set(name, value);
  });
  const write = saveMobileSnapshotKey(victim, firstKey);
  await started.promise;
  const firstErase = clearMobileEnvironment(victim);
  expect(victim.signal.aborted).toBe(true);
  expect(await loadMobileSnapshotKey(victim)).toBeUndefined();
  pending.resolve();
  vi.mocked(deleteItemAsync)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("SecureStore unavailable"));
  await Promise.allSettled([write, firstErase]);

  expect(await loadMobileSnapshotKey(mobileAccess.lease(victim.scope))).toBeUndefined();
  await authorizeMobileEnvironment(victim.scope);
  expect(await loadMobileSnapshotKey(mobileAccess.lease(victim.scope))).toBeUndefined();
  expect(await loadMobileSnapshotKey(peer)).toBe(firstKey);
  expect(await loadMobileSnapshotKey(other)).toBe(otherKey);
  await clearMobileService(peer.scope.origin);
  expect(await loadMobileSnapshotKey(peer)).toBeUndefined();
  expect(await loadMobileSnapshotKey(other)).toBe(otherKey);
});
