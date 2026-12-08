import { createHash } from "node:crypto";

import {
  formatVerificationCode,
  grantCommitmentMessage,
  verificationCodeMessage,
  type DeviceProof,
} from "../contract.ts";

/** Environment-side verification code: the Environment's own public key, device public key, Environment-issued grant challenge, and device-revealed commitment nonce. */
export function verificationCode(
  environmentKey: string,
  deviceKey: DeviceProof["key"],
  challenge: string,
  nonce: string,
): string {
  return formatVerificationCode(
    createHash("sha256")
      .update(verificationCodeMessage(environmentKey, deviceKey, challenge, nonce))
      .digest(),
  );
}

/** Whether the revealed nonce and device key match the commitment submitted when requesting the challenge. */
export function opensCommitment(
  commitment: string,
  deviceKey: DeviceProof["key"],
  nonce: string,
): boolean {
  return (
    createHash("sha256").update(grantCommitmentMessage(deviceKey, nonce)).digest("base64url") ===
    commitment
  );
}
