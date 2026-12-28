import { AccountSessionExpired } from "@sigo/accounts/client";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { deviceKeyEnvironments, getOrCreateDeviceKey } from "../environment/device-key.ts";
import { readAccountNotice, signedOutState } from "./account-session.ts";

// The Account API and the channel are the network boundaries; the device keys are real IndexedDB.

const readAccountEnvironments = vi.hoisted(() => vi.fn());
const endAccountSession = vi.hoisted(() => vi.fn(async () => undefined));
const endRemoteDeviceTrust = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./account-api.ts", () => ({ readAccountEnvironments, endAccountSession }));
vi.mock("../environment/environment-api.ts", () => ({ endRemoteDeviceTrust }));
vi.mock("../environment/remote-connection.ts", () => ({ browserRelayAccount: () => ({}) }));

const { signOut, pendingSignOut, signOutKey } = await import("./sign-out.ts");

const SERVICE = new URL("https://api.sigo.sh");
const OTHER = "https://api.sigo.sh:8443";

/** The browser refuses the database, as `indexedDB.open` does: by an exception, or by a failed request. */
function refuseDatabase(error: DOMException) {
  vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
    throw error;
  });
}

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  localStorage.clear();
  vi.clearAllMocks();
  for (const id of ["studio", "laptop"])
    await getOrCreateDeviceKey(`device:${SERVICE.origin}:${id}`);
  await getOrCreateDeviceKey(`device:${OTHER}:studio`);
  readAccountEnvironments.mockResolvedValue({
    environments: [
      { id: "studio", name: "Studio", online: true },
      { id: "laptop", name: "Laptop", online: false },
      { id: "never-opened", name: "Never opened", online: true },
    ],
  });
});

describe("signing out of a Service", () => {
  test("ends trust where it can, names the rest, and deletes this Service's keys only", async () => {
    expect(await signOut(SERVICE)).toEqual(["Laptop"]);
    expect(endRemoteDeviceTrust).toHaveBeenCalledTimes(1);
    expect(endAccountSession).toHaveBeenCalledTimes(1);
    expect(await deviceKeyEnvironments(SERVICE.origin)).toEqual([]);
    expect(await deviceKeyEnvironments(OTHER)).toEqual(["studio"]);
  });

  test("a session that already expired still ends in a sign-out without keys", async () => {
    readAccountEnvironments.mockRejectedValue(new AccountSessionExpired());
    expect(await signOut(SERVICE)).toEqual(["your computers"]);
    expect(endRemoteDeviceTrust).not.toHaveBeenCalled();
    expect(await deviceKeyEnvironments(SERVICE.origin)).toEqual([]);
  });

  test("a sign-out the Service did not take keeps the keys, so it can be retried", async () => {
    endAccountSession.mockRejectedValueOnce(new Error("Network request failed"));
    await expect(signOut(SERVICE)).rejects.toThrow("Network request failed");
    expect((await deviceKeyEnvironments(SERVICE.origin)).toSorted()).toEqual(["laptop", "studio"]);
    expect(pendingSignOut(SERVICE)).toBe(true);
    expect(pendingSignOut(new URL(OTHER))).toBe(false);
    expect(await signOut(SERVICE)).toEqual(["Laptop"]);
    expect(endRemoteDeviceTrust).toHaveBeenCalledOnce();
    expect(pendingSignOut(SERVICE)).toBe(false);
  });

  test("keys that cannot be read stop the sign-out before anything ends, so it can be retried", async () => {
    refuseDatabase(new DOMException("Internal error", "UnknownError"));
    await expect(signOut(SERVICE)).rejects.toThrow("Internal error");
    expect(endAccountSession).not.toHaveBeenCalled();
    expect(pendingSignOut(SERVICE)).toBe(true);
    expect(await signOut(SERVICE)).toEqual(["Laptop"]);
    expect(await deviceKeyEnvironments(SERVICE.origin)).toEqual([]);
  });

  test("an invalid checkpoint cannot skip notifying computers", async () => {
    localStorage.setItem(signOutKey(SERVICE), '{"environmentIds":[]}');
    expect(await signOut(SERVICE)).toEqual(["Laptop"]);
    expect(endRemoteDeviceTrust).toHaveBeenCalledOnce();
    expect(pendingSignOut(SERVICE)).toBe(false);
  });

  test("keys known at the start are deleted even when they cannot be listed again", async () => {
    endAccountSession.mockImplementationOnce(async () => {
      refuseDatabase(new DOMException("Internal error", "UnknownError"));
      return undefined;
    });
    expect(await signOut(SERVICE)).toEqual(["Laptop"]);
    expect(await deviceKeyEnvironments(SERVICE.origin)).toEqual([]);
  });

  test("a browser that blocks storage never had a key and signs out", async () => {
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("Storage is blocked", "SecurityError");
    });
    expect(await signOut(SERVICE)).toEqual([]);
    expect(endAccountSession).toHaveBeenCalledOnce();
  });
});

test("the sign-in page accepts only a well-formed list of unreached computers", () => {
  expect(signedOutState([])).toEqual({});
  const { accountNotice } = signedOutState(["Studio"]);
  expect(readAccountNotice(accountNotice)).toEqual({ kind: "signed-out", unreached: ["Studio"] });
  expect(readAccountNotice("account-deleted")).toBe("account-deleted");
  expect(readAccountNotice({ kind: "signed-out", unreached: [1] })).toBeUndefined();
});
