import { accountQueryKeys } from "@sigo/accounts/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { offlineSnapshotKey, offlineSnapshotTtl, type OfflineSnapshotScope } from "@sigo/state";
import { createTestQueryClient } from "@sigo/state/testing";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  authorizeMobileService,
  bindMobileAccessQueries,
  clearMobileService,
} from "../security/access-scopes.ts";
import { keepAccount, restoreAccount } from "./kept-account.ts";

const phone = vi.hoisted(() => ({
  bearer: "" as string | undefined,
  records: new Map<string, { origin: string; encoded: string }>(),
}));

vi.mock("./account-client.ts", () => ({ readStoredBearer: () => phone.bearer }));
vi.mock("@sigo/bots/headless", () => ({ botCleanup: {} }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock("expo-sqlite/kv-store", () => {
  const values = new Map<string, string>();
  return {
    default: {
      getAllKeysSync: () => [...values.keys()],
      getItemSync: (name: string) => values.get(name) ?? null,
      setItemSync: (name: string, value: string) => values.set(name, value),
      removeItemSync: (name: string) => values.delete(name),
    },
  };
});
vi.mock("../storage/offline-snapshot-db.ts", () => ({
  readMobileOfflineSnapshot: async (scope: OfflineSnapshotScope, topic: string) =>
    phone.records.get(offlineSnapshotKey(scope, topic))?.encoded,
  writeMobileOfflineSnapshot: async (scope: OfflineSnapshotScope, topic: string, encoded: string) =>
    void phone.records.set(offlineSnapshotKey(scope, topic), { origin: scope.origin, encoded }),
  eraseMobileOfflineSnapshots: async ({ origin }: { origin: string }) => {
    for (const [name, record] of phone.records)
      if (record.origin === origin) phone.records.delete(name);
  },
}));

const NOW = Date.parse("2026-12-31T10:00:00Z");
const session = {
  user: { id: "u1", name: "Mei", email: "mei@example.com" },
  session: { expiresAt: new Date(NOW + 30 * 24 * 60 * 60_000) },
};
const computers = {
  quota: 10,
  environments: [
    {
      id: "studio",
      name: "Mac Studio",
      publicKey: "p".repeat(87),
      linkedAt: new Date(0),
      online: true,
      latencyMs: 12,
      lastSeenAt: new Date(NOW),
    },
  ],
} satisfies AccountEnvironments;

let origin: string;
let runs = 0;
let unbind: () => void;

/** A start of the app: nothing in memory. */
function start(): QueryClient {
  unbind?.();
  const client = createTestQueryClient();
  unbind = bindMobileAccessQueries(client);
  return client;
}
const sessionOf = (client: QueryClient) => client.getQueryData(accountQueryKeys.session(origin));
const computersOf = (client: QueryClient) =>
  client.getQueryState<AccountEnvironments>(accountQueryKeys.environments(origin));

async function keep() {
  start().setQueryData(accountQueryKeys.session(origin), session);
  keepAccount(origin, computers);
  await vi.waitFor(() => expect(phone.records.size).toBe(1));
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  phone.records.clear();
  // Each run has a session and a Service of its own.
  runs += 1;
  phone.bearer = `bearer-${runs}`;
  origin = `https://kept-${runs}.example.test`;
});
afterEach(() => {
  unbind();
  vi.useRealTimers();
});

it("shows who is signed in and the computers when the app starts again, with the age of the list", async () => {
  await keep();
  vi.setSystemTime(NOW + 5 * 60_000);
  const client = start();
  await restoreAccount(client, origin);
  expect(sessionOf(client)).toEqual(session);
  expect(computersOf(client)?.data).toEqual(computers);
  expect(computersOf(client)?.dataUpdatedAt).toBe(NOW);
});

it("leaves what the Service answered already, also that nobody is signed in", async () => {
  await keep();
  const signedOut = start();
  signedOut.setQueryData(accountQueryKeys.session(origin), null);
  await restoreAccount(signedOut, origin);
  expect(sessionOf(signedOut)).toBeNull();
  expect(computersOf(signedOut)?.data).toBeUndefined();

  const answered = start();
  const renamed = { ...session, user: { ...session.user, name: "Mei Lin" } };
  answered.setQueryData(accountQueryKeys.session(origin), renamed);
  await restoreAccount(answered, origin);
  expect(sessionOf(answered)).toEqual(renamed);
  expect(computersOf(answered)?.data).toEqual(computers);
});

it("shows nothing to another session, after a week, or once the session has ended", async () => {
  await keep();
  const own = phone.bearer;
  phone.bearer = "of-another-account";
  const other = start();
  await restoreAccount(other, origin);
  expect(sessionOf(other)).toBeUndefined();

  phone.bearer = undefined;
  const nobody = start();
  await restoreAccount(nobody, origin);
  expect(sessionOf(nobody)).toBeUndefined();

  phone.bearer = own;
  vi.setSystemTime(NOW + offlineSnapshotTtl);
  const late = start();
  await restoreAccount(late, origin);
  expect(sessionOf(late)).toBeUndefined();
});

it("does not outlive the session itself", async () => {
  const client = start();
  const expiresAt = new Date(NOW + 60_000);
  client.setQueryData(accountQueryKeys.session(origin), { ...session, session: { expiresAt } });
  keepAccount(origin, computers);
  await vi.waitFor(() => expect(phone.records.size).toBe(1));
  vi.setSystemTime(NOW + 60_000);
  const late = start();
  await restoreAccount(late, origin);
  expect(sessionOf(late)).toBeUndefined();
});

it("is gone after signing out, and nothing is written while the Service is closed", async () => {
  await keep();
  await clearMobileService(origin);
  expect(phone.records.size).toBe(0);

  phone.bearer = `${phone.bearer}-late`;
  start().setQueryData(accountQueryKeys.session(origin), session);
  keepAccount(origin, computers);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(phone.records.size).toBe(0);
  await authorizeMobileService(origin);
});

it("writes at most once a minute", async () => {
  await keep();
  phone.records.clear();
  vi.setSystemTime(NOW + 59_000);
  keepAccount(origin, computers);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(phone.records.size).toBe(0);
  vi.setSystemTime(NOW + 60_000);
  keepAccount(origin, computers);
  await vi.waitFor(() => expect(phone.records.size).toBe(1));
});
