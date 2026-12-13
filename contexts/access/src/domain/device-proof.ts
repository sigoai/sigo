import { createHash, createPublicKey, verify } from "node:crypto";

import { proofMessage, type DeviceProof, type ProofPurpose } from "../contract.ts";

function fingerprint(key: ReturnType<typeof createPublicKey>): string {
  return createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
}

/** Identity of the ECDSA key whose proof was verified by the Secure channel handshake. */
export function identifyChannelDevice(point: Uint8Array): { id: string; key: DeviceProof["key"] } {
  if (point.length !== 65 || point[0] !== 4) throw new Error("Invalid channel device key.");
  const key: DeviceProof["key"] = {
    kty: "EC",
    crv: "P-256",
    x: Buffer.from(point.subarray(1, 33)).toString("base64url"),
    y: Buffer.from(point.subarray(33)).toString("base64url"),
  };
  return { id: fingerprint(createPublicKey({ key, format: "jwk" })), key };
}

export function identifyDevice(purpose: ProofPurpose, proof: DeviceProof): string | undefined {
  try {
    const key = createPublicKey({ key: proof.key, format: "jwk" });
    const verified = verify(
      "sha256",
      Buffer.from(proofMessage(purpose, proof.challenge)),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(proof.signature, "base64url"),
    );
    if (verified) return fingerprint(key);
  } catch {
    // Coordinates may pass wire-format validation yet still fail to form a valid elliptic-curve public key.
    return undefined;
  }
  return undefined;
}
