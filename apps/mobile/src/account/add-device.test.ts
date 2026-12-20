import { sha256 } from "@noble/hashes/sha2.js";
import { AddDeviceRefused } from "@sigo/access/client";
import { environmentKeyFingerprint, type AddDeviceCode } from "@sigo/access/contract";
import { beforeEach, expect, test, vi } from "vitest";

import { createPhonePairing } from "./add-device.ts";

const fixture = vi.hoisted(() => ({
  readBearer: vi.fn(),
  readStoredBearer: vi.fn(),
  preview: vi.fn(),
  readSession: vi.fn(),
  readEnvironments: vi.fn(),
  connect: vi.fn(),
  redeem: vi.fn(),
  activate: vi.fn(),
  cancel: vi.fn(),
  signOut: vi.fn(),
  dispose: vi.fn(),
  promote: vi.fn(),
  verify: vi.fn(),
  loadService: vi.fn(),
}));

vi.mock("@sigo/accounts/client", () => ({
  AccountApi: class {
    bearer: () => Promise<string | undefined>;
    constructor(_service: URL, options: { bearer: () => Promise<string | undefined> }) {
      this.bearer = options.bearer;
    }
    previewAddDeviceLogin = fixture.preview;
    async readSession() {
      return fixture.readSession(await this.bearer());
    }
    async readEnvironments() {
      return fixture.readEnvironments(await this.bearer());
    }
    async signOut() {
      return fixture.signOut(await this.bearer());
    }
  },
  AccountSessionExpired: class extends Error {},
}));
vi.mock("./account-client.ts", () => ({
  readBearer: fixture.readBearer,
  readStoredBearer: fixture.readStoredBearer,
  redeemAddDeviceLogin: fixture.redeem,
}));
vi.mock("./service-choice.ts", () => ({ loadServiceChoice: fixture.loadService }));
vi.mock("../environment/relay.ts", () => ({ redeemAddDeviceCode: fixture.connect }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "Phone", kind: "phone" }),
}));

const pin = "BBBB";
const code: AddDeviceCode = {
  service: "https://api.example.test",
  environmentId: "env-1",
  fingerprint: await environmentKeyFingerprint(pin, sha256),
  code: "fixture-code",
  login: "fixture-login",
  account: "Same display name",
  computer: "Actual Computer",
};
const active = "active-session";
const handoff = "candidate-session";

function account(id: string) {
  return { user: { id, name: "Same display name" } };
}

beforeEach(() => {
  vi.resetAllMocks();
  fixture.loadService.mockReturnValue(new URL(code.service));
  fixture.readBearer.mockResolvedValue(active);
  fixture.readStoredBearer.mockReturnValue(active);
  fixture.preview.mockResolvedValue(account("new").user);
  fixture.readSession.mockImplementation((bearer) => account(bearer === handoff ? "new" : "old"));
  fixture.readEnvironments.mockResolvedValue({
    environments: [{ id: code.environmentId, publicKey: pin, name: "Actual Computer" }],
  });
  fixture.redeem.mockResolvedValue({ bearer: handoff, activate: fixture.activate });
  fixture.connect.mockResolvedValue({
    serviceOrigin: code.service,
    environmentId: code.environmentId,
    dispose: fixture.dispose,
    promote: fixture.promote,
    verify: fixture.verify,
  });
  fixture.cancel.mockResolvedValue(undefined);
});

test("reuses a signed-in account identified by the Service without redeeming its login handoff", async () => {
  fixture.preview.mockResolvedValue(account("old").user);
  const attempt = createPhonePairing(code);
  await expect(attempt.review()).resolves.toMatchObject({
    action: "Connect",
    computer: "Actual Computer",
  });
  const ready = await attempt.connect(() => undefined);
  expect(ready.computer).toEqual({ id: code.environmentId, name: "Actual Computer" });
  expect(fixture.redeem).not.toHaveBeenCalled();
  expect(fixture.connect).toHaveBeenCalledWith(
    new URL(code.service),
    code.environmentId,
    pin,
    { code: code.code, device: { name: "Phone", kind: "phone" } },
    expect.any(AbortSignal),
    expect.objectContaining({ bearer: active }),
  );
});

test("identical display names still require an explicit account switch and activation only after access", async () => {
  const attempt = createPhonePairing(code);
  await expect(attempt.review()).resolves.toMatchObject({
    action: "Switch account and connect",
    current: { account: code.account, service: "api.example.test" },
  });
  expect(fixture.redeem).not.toHaveBeenCalled();
  expect(fixture.readEnvironments).not.toHaveBeenCalled();
  fixture.connect.mockRejectedValueOnce(new Error("offline"));
  await expect(attempt.connect(() => undefined)).rejects.toThrow("offline");
  expect(fixture.activate).not.toHaveBeenCalled();
  const ready = await attempt.connect(() => undefined);
  expect(fixture.redeem).toHaveBeenCalledTimes(1);
  expect(fixture.readEnvironments).toHaveBeenCalledWith(handoff);
  expect(fixture.activate).not.toHaveBeenCalled();
  ready.activate(() => true);
  expect(fixture.activate).toHaveBeenCalledTimes(1);
  attempt.dispose();
  expect(fixture.signOut).not.toHaveBeenCalled();
});

test("losing the ready connection before activation preserves the previous Account", async () => {
  const attempt = createPhonePairing(code);
  await attempt.review();
  fixture.verify.mockRejectedValueOnce(new Error("offline"));
  await expect(attempt.connect(() => undefined)).rejects.toThrow("offline");
  expect(fixture.activate).not.toHaveBeenCalled();
  const ready = await attempt.connect(() => undefined);
  ready.activate(() => true);
  expect(fixture.redeem).toHaveBeenCalledTimes(1);
  expect(fixture.activate).toHaveBeenCalledTimes(1);
});

test.each(["approval_denied", "approval_expired", "approval_cancelled"] as const)(
  "%s leaves the active account unchanged and revokes only its candidate",
  async (reason) => {
    const attempt = createPhonePairing(code);
    await attempt.review();
    fixture.connect.mockRejectedValue(new AddDeviceRefused(reason));
    await expect(attempt.connect(() => undefined)).rejects.toMatchObject({ reason });
    attempt.dispose();
    await vi.waitFor(() => expect(fixture.signOut).toHaveBeenCalledExactlyOnceWith(handoff));
    expect(fixture.activate).not.toHaveBeenCalled();
  },
);

test("cancels a pending approval before aborting the transport", async () => {
  const attempt = createPhonePairing(code);
  await attempt.review();
  fixture.connect.mockImplementation(async (_, __, ___, ____, signal, options) => {
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      options.pending({ code: "test-code", expiresAt: Date.now() + 60_000 }, async () => {
        expect(signal.aborted).toBe(false);
        await fixture.cancel();
      });
    });
    signal.throwIfAborted();
  });
  await expect(attempt.connect(() => attempt.dispose())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fixture.cancel).toHaveBeenCalledTimes(1);
  expect(fixture.activate).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(fixture.signOut).toHaveBeenCalledExactlyOnceWith(handoff));
});

test("a cancelled attempt cannot use a candidate returned by a slow login exchange", async () => {
  const attempt = createPhonePairing(code);
  await attempt.review();
  fixture.redeem.mockImplementation(async () => {
    attempt.dispose();
    return { bearer: handoff, activate: fixture.activate };
  });
  await expect(attempt.connect(() => undefined)).rejects.toMatchObject({ name: "AbortError" });
  expect(fixture.connect).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(fixture.signOut).toHaveBeenCalledExactlyOnceWith(handoff));
});

test("a new active bearer written during local preparation prevents activation", async () => {
  const attempt = createPhonePairing(code);
  await attempt.review();
  const ready = await attempt.connect(() => undefined);
  fixture.readStoredBearer.mockReturnValue("new-active-session");
  expect(() => ready.activate(() => true)).toThrowError(
    expect.objectContaining({ name: "PairingContextChanged" }),
  );
  expect(fixture.activate).not.toHaveBeenCalled();
});

test("a replaced active session invalidates a previously reviewed pairing", async () => {
  const attempt = createPhonePairing(code);
  await attempt.review();
  fixture.readBearer.mockResolvedValue("new-active-session");
  await expect(attempt.connect(() => undefined)).rejects.toMatchObject({
    name: "PairingContextChanged",
  });
  expect(fixture.redeem).not.toHaveBeenCalled();
  expect(fixture.connect).not.toHaveBeenCalled();
});

test.each([
  { environments: [{ id: "other", publicKey: pin }], reason: "not_in_account" },
  { environments: [{ id: code.environmentId, publicKey: "CCCC" }], reason: "key_mismatch" },
])("rejects $reason before opening a Secure channel", async ({ environments, reason }) => {
  fixture.readEnvironments.mockResolvedValue({ environments });
  const attempt = createPhonePairing(code);
  await attempt.review();
  await expect(attempt.connect(() => undefined)).rejects.toMatchObject({ reason });
  expect(fixture.connect).not.toHaveBeenCalled();
});

test("a different Service needs confirmation even with an existing matching session", async () => {
  fixture.loadService.mockReturnValue(new URL("https://previous.example.test"));
  fixture.preview.mockResolvedValue(account("old").user);
  const attempt = createPhonePairing(code);
  await expect(attempt.review()).resolves.toMatchObject({
    action: "Switch account and connect",
    current: { service: "previous.example.test" },
  });
  expect(fixture.connect).not.toHaveBeenCalled();
});

test("a signed-out phone must choose to sign in and connect", async () => {
  fixture.readBearer.mockResolvedValue(undefined);
  fixture.readSession.mockResolvedValue(null);
  const attempt = createPhonePairing(code);
  await expect(attempt.review()).resolves.toMatchObject({
    action: "Sign in and connect",
    current: undefined,
  });
  expect(fixture.redeem).not.toHaveBeenCalled();
});

test("a candidate Account verifies the QR-provided Computer name before redeeming the Host ticket", async () => {
  const attempt = createPhonePairing({ ...code, computer: "Different Computer" });
  await expect(attempt.review()).resolves.toMatchObject({
    computer: "Different Computer",
    computerVerified: false,
  });
  expect(fixture.readEnvironments).not.toHaveBeenCalled();
  await expect(attempt.connect(() => undefined)).rejects.toMatchObject({
    name: "PairingComputerChanged",
    computer: "Actual Computer",
  });
  expect(fixture.connect).not.toHaveBeenCalled();
  const ready = await attempt.connect(() => undefined);
  expect(ready.computer.name).toBe("Actual Computer");
  expect(fixture.redeem).toHaveBeenCalledTimes(1);
  expect(fixture.connect).toHaveBeenCalledTimes(1);
});
