import {
  formatVerificationCode,
  grantCommitmentMessage,
  verificationCodeMessage,
  type DeviceKey,
} from "../contract.ts";

// Device-side commitment and verification code for the grant handshake (React-free).

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Platform SHA-256: `crypto.subtle` on Web, noble on mobile. */
export type Sha256 = (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;

/** Device-side grant handshake: nonce is revealed on redemption; commitment is sent with the `grant` challenge request. */
export interface GrantHandshake {
  nonce: string;
  commitment: string;
}

/**
 * Call after pinning the Environment public key and before requesting the `grant` challenge:
 * generates a 32-byte random nonce and computes the commitment. Generate fresh per grant; never reuse.
 */
export async function commitGrant(key: DeviceKey, sha256: Sha256): Promise<GrantHandshake> {
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await sha256(new TextEncoder().encode(grantCommitmentMessage(key, nonce)));
  return { nonce, commitment: base64url(digest) };
}

/**
 * Device-side verification code: derived from the Account-provided Environment public key (tunnel
 * pin), this device's public key, the signed grant challenge, and the device's revealed nonce.
 * Never accept a code returned by the Environment: if a MITM swaps the pin, the two sides' codes will not match.
 */
export async function deviceVerificationCode(
  pin: string,
  proof: { key: DeviceKey; challenge: string },
  nonce: string,
  sha256: Sha256,
): Promise<string> {
  const message = verificationCodeMessage(pin, proof.key, proof.challenge, nonce);
  return formatVerificationCode(await sha256(new TextEncoder().encode(message)));
}

/**
 * Verification code of an Add phone request. The scanned Add-device code takes the place of the
 * challenge; `add_device_verification_code` in `sigo-access` is the other side.
 */
export function addDeviceVerificationCode(
  identity: { pin: string; key: DeviceKey; sha256: Sha256 },
  addDeviceCode: string,
): Promise<string> {
  return deviceVerificationCode(
    identity.pin,
    { key: identity.key, challenge: addDeviceCode },
    "add-device",
    identity.sha256,
  );
}
