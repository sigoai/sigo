import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";

import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { beforeEach, expect, it, vi } from "vitest";

import { fakeEnvironmentConnection } from "../test/environment-connection.ts";
import { trustedExplainerDevice } from "./explainer-follow-up-device.ts";

const fixture = vi.hoisted(() => ({
  loadDevice: vi.fn(),
  listDevices: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  delete: vi.fn(),
  connection: vi.fn(),
}));

vi.mock("../environment/device-key.ts", () => ({ loadDevice: fixture.loadDevice }));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: fixture.connection }));
vi.mock("../account/account-client.ts", () => ({ readBearer: async () => "signed-in-fixture" }));
vi.mock("../security/access-scopes.ts", async () => {
  const { createAccessScopeCoordinator } = await import("@sigo/state/react");
  return { mobileAccess: createAccessScopeCoordinator(async () => undefined) };
});
vi.mock("../storage/offline-snapshot-db.ts", () => ({
  readMobileOfflineSnapshot: fixture.read,
  writeMobileOfflineSnapshot: fixture.write,
  deleteMobileOfflineSnapshot: fixture.delete,
}));

const access = {
  service: new URL("https://service.example"),
  accountId: "owner",
  bearerHash: createHash("sha256").update("signed-in-fixture").digest("hex"),
};
const computer = {
  id: "desktop",
  label: "Mac mini",
  online: true,
  generation: "original",
  linkedAt: new Date(0),
};
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { x, y } = privateKey.export({ format: "jwk" });
if (!x || !y) throw new Error("Missing public key coordinates");
const key = { kty: "EC", crv: "P-256", x, y } as const;
const device = {
  key,
  publicKey: Buffer.concat([
    Buffer.from([4]),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]),
};
const fingerprint = createHash("sha256")
  .update(createPublicKey({ key, format: "jwk" }).export({ type: "spki", format: "der" }))
  .digest("hex");

beforeEach(() => {
  vi.resetAllMocks();
  fixture.loadDevice.mockResolvedValue(device);
  fixture.connection.mockReturnValue(
    fakeEnvironmentConnection({ rpc: createFakeRpcClient(() => fixture.listDevices()) }),
  );
  fixture.write.mockResolvedValue(undefined);
  fixture.delete.mockResolvedValue(undefined);
});

it("uses the existing key only when the Computer confirms its fingerprint", async () => {
  fixture.listDevices.mockResolvedValue({
    currentDeviceId: fingerprint,
    devices: [{ id: fingerprint }],
  });
  await expect(trustedExplainerDevice(access, computer, AbortSignal.timeout(500))).resolves.toBe(
    device,
  );
  expect(fixture.loadDevice).toHaveBeenCalledWith("relay:https://service.example|desktop");
  const stored = fixture.write.mock.calls[0]?.[2];
  fixture.read.mockResolvedValue(stored);
  await expect(
    trustedExplainerDevice(access, { ...computer, online: false }, AbortSignal.timeout(500)),
  ).resolves.toBe(device);
  await expect(
    trustedExplainerDevice(
      access,
      { ...computer, online: false, generation: "new-link" },
      AbortSignal.timeout(500),
    ),
  ).rejects.toThrow("trust could not be checked");
});

it("explains distrust and clears cached trust when the Computer refuses this key", async () => {
  fixture.listDevices.mockResolvedValue({ currentDeviceId: "other-device", devices: [] });
  await expect(trustedExplainerDevice(access, computer, AbortSignal.timeout(500))).rejects.toThrow(
    "This phone is not trusted by Mac mini.",
  );
  expect(fixture.write).not.toHaveBeenCalled();
  expect(fixture.delete).toHaveBeenCalledTimes(1);
});

it("treats an access denial from the Computer as distrust", async () => {
  fixture.listDevices.mockRejectedValue(
    new DaemonRpcError(StatusCode.PERMISSION_DENIED, "device_revoked", "Denied"),
  );
  await expect(trustedExplainerDevice(access, computer, AbortSignal.timeout(500))).rejects.toThrow(
    "This phone is not trusted by Mac mini.",
  );
  expect(fixture.delete).toHaveBeenCalledTimes(1);
});
