import { createHash, createPublicKey } from "node:crypto";

import type { DeviceKey } from "../contract.ts";

function fingerprint(key: ReturnType<typeof createPublicKey>): string {
  return createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
}

/** Identity of the ECDSA key whose proof was verified by the Secure channel handshake. */
export function identifyChannelDevice(point: Uint8Array): { id: string; key: DeviceKey } {
  if (point.length !== 65 || point[0] !== 4) throw new Error("Invalid channel device key.");
  const key: DeviceKey = {
    kty: "EC",
    crv: "P-256",
    x: Buffer.from(point.subarray(1, 33)).toString("base64url"),
    y: Buffer.from(point.subarray(33)).toString("base64url"),
  };
  return { id: fingerprint(createPublicKey({ key, format: "jwk" })), key };
}
