import { createHash, createPublicKey, verify } from "node:crypto";

import { proofMessage, type DeviceProof, type ProofPurpose } from "../contract.ts";

export function identifyDevice(purpose: ProofPurpose, proof: DeviceProof): string | undefined {
  try {
    const key = createPublicKey({ key: proof.key, format: "jwk" });
    const verified = verify(
      "sha256",
      Buffer.from(proofMessage(purpose, proof.challenge)),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(proof.signature, "base64url"),
    );
    if (verified)
      return createHash("sha256")
        .update(key.export({ type: "spki", format: "der" }))
        .digest("hex");
  } catch {
    // Coordinates may pass wire-format validation yet still fail to form a valid elliptic-curve public key.
    return undefined;
  }
  return undefined;
}
