import type { AddDeviceCode } from "@sigo/access/contract";
import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys, accountSessionQueryOptions } from "@sigo/accounts/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bindMobileAccessQueries, clearMobileService } from "../security/access-scopes.ts";
import type { ReadyPairing } from "./add-device.ts";
import { saveServiceChoice } from "./service-choice.ts";
import { usePhonePairing } from "./use-phone-pairing.ts";

const eraseSnapshots = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../storage/offline-snapshot-db.ts", () => ({
  eraseMobileOfflineSnapshots: eraseSnapshots,
}));
const parkAccount = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./parked-accounts.ts", () => ({ parkAccount }));
vi.mock("./account-client.ts", () => ({
  readStoredBearer: () => "next-session",
  readStoredCookie: () => "current-cookie",
}));
vi.mock("../environment/relay.ts", () => ({ redeemAddDeviceCode: vi.fn() }));
vi.mock("../environment/device-label.ts", () => ({ mobileDeviceLabel: vi.fn() }));

const service = new URL("https://pairing.example.test");
const code: AddDeviceCode = {
  service: service.origin,
  environmentId: "env-1",
  fingerprint: "fixture-fingerprint",
  code: "fixture-code",
  login: "fixture-login",
  account: "Ada",
  computer: "Studio",
};
const session: AccountSession = {
  session: { expiresAt: new Date("2100-01-01T00:00:00Z") },
  user: { id: "user-1", name: "Ada", email: "ada@example.test" },
};

/** The phone already holds this Account's session, so pairing brings no replacement bearer. */
const ready: ReadyPairing = {
  computer: { id: code.environmentId, name: code.computer },
  service,
  replacementBearer: undefined,
  replaced: undefined,
  validate: async () => undefined,
  prepareAccess: async () => undefined,
  activate: (selectService) => void selectService(service),
};

const readSession = vi.fn(async () => session);
const onReady = vi.fn();
let client: ReturnType<typeof createTestQueryClient>;
let unbind: () => void;
let pairing: ReturnType<typeof usePhonePairing>;
let shown: (string | undefined)[];

function Home() {
  const current = usePhonePairing(code, { service, choose: () => true }, onReady);
  const { data } = useQuery(accountSessionQueryOptions(service.origin, readSession));
  useEffect(() => {
    pairing = current;
    shown.push(data?.user.name);
  });
  return null;
}

async function openHome() {
  await act(async () =>
    createRoot().render(
      <QueryClientProvider client={client}>
        <Home />
      </QueryClientProvider>,
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  shown = [];
  client = createTestQueryClient();
  unbind = bindMobileAccessQueries(client);
  saveServiceChoice(service);
});

afterEach(() => {
  unbind();
  client.clear();
});

it("shows the reused Account after pairing reopens a closed Service", async () => {
  await openHome();
  await act(() => clearMobileService(service.origin));
  expect(shown.at(-1)).toBeUndefined();

  await act(() => pairing.confirm(ready));

  await vi.waitFor(() => expect(shown.at(-1)).toBe("Ada"));
  expect(pairing.pending).toBeUndefined();
  expect(onReady).toHaveBeenCalledWith(ready.computer, false);
});

it("keeps a signed-in home on screen while it checks the session again", async () => {
  client.setQueryData(accountQueryKeys.session(service.origin), session);
  await openHome();

  await act(() => pairing.confirm(ready));

  await vi.waitFor(() => expect(readSession).toHaveBeenCalledTimes(1));
  expect(new Set(shown)).toEqual(new Set(["Ada"]));
});

it("keeps the account in use on the phone when the computer belongs to another one", async () => {
  await openHome();
  const activate = vi.fn(() => expect(parkAccount).toHaveBeenCalledTimes(1));
  const replaced = { id: "user-1", name: "Ada", email: "ada@example.test" };
  await act(() =>
    pairing.confirm({ ...ready, replacementBearer: "next-session", replaced, activate }),
  );
  // The key for the new computer exists already, and belongs to the account that comes in.
  expect(parkAccount).toHaveBeenCalledWith(service, replaced, "current-cookie", "env-1");
  expect(activate).toHaveBeenCalledTimes(1);
  expect(onReady).toHaveBeenCalledWith(ready.computer, true);
});

it("stays signed out with the pairing open until local cleanup succeeds", async () => {
  await openHome();
  readSession.mockClear();
  eraseSnapshots.mockRejectedValue(new Error("Encrypted SQLite is unavailable."));
  await act(() => clearMobileService(service.origin));

  await act(() =>
    expect(pairing.confirm(ready)).rejects.toMatchObject({ name: "PairingSessionSaveFailed" }),
  );
  expect(readSession).not.toHaveBeenCalled();
  expect(shown.at(-1)).toBeUndefined();
  expect(pairing.pending).toBeDefined();
  expect(onReady).not.toHaveBeenCalled();

  eraseSnapshots.mockResolvedValue(undefined);
  await act(() => pairing.confirm(ready));
  await vi.waitFor(() => expect(shown.at(-1)).toBe("Ada"));
});
