import type { DeviceSigner, ResponderOptions, StaticEnvironmentKey } from "../src/index.ts";

interface TestIdentity {
  environmentKey: StaticEnvironmentKey;
  device: DeviceSigner;
  verifyDevice: ResponderOptions["verifyDevice"];
}

export async function testIdentity(): Promise<TestIdentity> {
  const environment = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const identity = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const device: DeviceSigner = {
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", identity.publicKey)),
    sign: async (bytes) =>
      new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, identity.privateKey, bytes),
      ),
  };
  const verifyDevice: ResponderOptions["verifyDevice"] = (publicKey) =>
    publicKey.every((byte, index) => byte === device.publicKey[index]) ? "trusted" : "reject";
  return {
    environmentKey: { environmentId: "environment-a", ...environment },
    device,
    verifyDevice,
  };
}
