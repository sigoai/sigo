import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { deviceKeyEnvironments, getOrCreateDeviceKey } from "../environment/device-key.ts";
import { deleteAccount } from "./account-api.ts";

// The Service is the network boundary; the device keys are real IndexedDB.

const SERVICE = new URL("https://delete.example.test");
const OTHER = "https://other.example.test";

beforeEach(async () => {
  localStorage.setItem(`sigo-account:${SERVICE.origin}`, "account-session");
  await getOrCreateDeviceKey(`device:${SERVICE.origin}:studio`);
  await getOrCreateDeviceKey(`device:${OTHER}:studio`);
});

afterEach(() => vi.unstubAllGlobals());

test("a deleted account takes this browser's device keys of its Service with it", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ success: true }));
  await deleteAccount(SERVICE);
  expect(await deviceKeyEnvironments(SERVICE.origin)).toEqual([]);
  expect(await deviceKeyEnvironments(OTHER)).toEqual(["studio"]);
});

test("a deletion the Service refused keeps the keys", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ code: "unavailable" }, { status: 503 }));
  await expect(deleteAccount(SERVICE)).rejects.toThrow("Account deletion failed.");
  expect(await deviceKeyEnvironments(SERVICE.origin)).toEqual(["studio"]);
});
