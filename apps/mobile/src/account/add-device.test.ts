import { sha256 } from "@noble/hashes/sha2.js";
import { AddDeviceRefused } from "@sigo/access/client";
import { environmentKeyFingerprint, type AddDeviceCode } from "@sigo/access/contract";
import { beforeEach, expect, test, vi } from "vitest";

import { addThisPhone } from "./add-device.ts";

const fixture = vi.hoisted(() => ({
  readEnvironments: vi.fn(),
  redeem: vi.fn(),
  signIn: vi.fn(),
}));

vi.mock("../environment/relay.ts", () => ({ redeemAddDeviceCode: fixture.redeem }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "Phone", kind: "phone" }),
}));
vi.mock("../security/access-scopes.ts", () => ({
  authorizeMobileService: vi.fn(),
  clearMobileService: vi.fn(),
}));
vi.mock("./account-api.ts", () => ({
  accountApi: () => ({ readEnvironments: fixture.readEnvironments }),
  AccountSessionExpired: class extends Error {},
}));
vi.mock("./account-client.ts", () => ({
  readBearer: async () => "existing-session",
  signInWithAddDeviceLogin: fixture.signIn,
}));

const pin = "BBBB";
const code: AddDeviceCode = {
  service: "https://api.example.test",
  environmentId: "env-1",
  fingerprint: await environmentKeyFingerprint(pin, sha256),
  code: "fixture-code",
  login: "fixture-login",
  account: "Account",
  computer: "Computer",
};

beforeEach(() => {
  vi.resetAllMocks();
  fixture.readEnvironments.mockResolvedValue({
    environments: [{ id: code.environmentId, publicKey: pin }],
  });
  fixture.signIn.mockResolvedValue(true);
  fixture.redeem.mockResolvedValue({
    serviceOrigin: code.service,
    environmentId: code.environmentId,
  });
});

test("redeems the ticket using only the signed-in Computer whose pin matches the QR fingerprint", async () => {
  const signal = new AbortController().signal;
  await expect(addThisPhone(code, signal)).resolves.toEqual({
    serviceOrigin: code.service,
    environmentId: code.environmentId,
  });
  expect(fixture.signIn).toHaveBeenCalledExactlyOnceWith(new URL(code.service), code.login);
  expect(fixture.redeem).toHaveBeenCalledExactlyOnceWith(
    new URL(code.service),
    code.environmentId,
    pin,
    { code: code.code, device: { name: "Phone", kind: "phone" } },
    signal,
  );
});

test.each([
  { environments: [{ id: "other", publicKey: pin }], reason: "not_in_account" },
  { environments: [{ id: code.environmentId, publicKey: "CCCC" }], reason: "key_mismatch" },
])("rejects $reason before opening a Secure channel", async ({ environments, reason }) => {
  fixture.readEnvironments.mockResolvedValue({ environments });
  await expect(addThisPhone(code, new AbortController().signal)).rejects.toMatchObject({ reason });
  expect(fixture.redeem).not.toHaveBeenCalled();
});

test("reports an expired or used ticket and does not automatically redeem it again", async () => {
  fixture.redeem.mockRejectedValue(new AddDeviceRefused("invalid_ticket"));
  await expect(addThisPhone(code, new AbortController().signal)).rejects.toMatchObject({
    reason: "invalid_ticket",
  });
  expect(fixture.redeem).toHaveBeenCalledTimes(1);
});

test("an aborted scan cannot redeem its ticket after a slow directory response", async () => {
  const controller = new AbortController();
  fixture.readEnvironments.mockImplementation(async () => {
    controller.abort();
    return { environments: [{ id: code.environmentId, publicKey: pin }] };
  });
  await expect(addThisPhone(code, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(fixture.redeem).not.toHaveBeenCalled();
});
