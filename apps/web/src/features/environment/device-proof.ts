import {
  challengeResponseSchema,
  type DeviceProof,
  type ProofPurpose,
} from "@sigo/access/contract";
import type { KyInstance } from "ky";

import { signChallenge } from "./device-key.ts";

/**
 * Fetch a challenge for `purpose` and sign it with this device's key. The challenge binds to the session it was
 * requested on, so present the proof through the same `api` (an `EnvironmentLease` for workbench requests).
 */
export async function proveDevice(
  via: { readonly api: KyInstance },
  purpose: ProofPurpose,
  key: CryptoKeyPair,
  signal?: AbortSignal,
  /** `grant` purpose must include a device commitment (see `commitGrant`). */
  commitment?: string,
): Promise<DeviceProof> {
  const reply = await via.api
    .post("/api/challenge", {
      json: { purpose, ...(commitment && { commitment }) },
      ...(signal && { signal }),
    })
    .json();
  const { challenge } = challengeResponseSchema.parse(reply);
  return signChallenge(key, purpose, challenge);
}
