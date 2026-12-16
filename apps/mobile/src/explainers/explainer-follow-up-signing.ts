import { sha256 } from "@noble/hashes/sha2.js";
import {
  followUpSigningBytes,
  normalizeFollowUpSignature,
  type FollowUpIntent,
  type SignedFollowUp,
} from "@sigo/explainers/contract";

export function mobileFollowUpDigest(text: string): string {
  const hashed = sha256(new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...hashed))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function signMobileExplainerFollowUp(
  accountId: string,
  intent: FollowUpIntent,
  device: {
    key: SignedFollowUp["publicKey"];
    sign: (bytes: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;
  },
): Promise<SignedFollowUp> {
  const signed = await device.sign(followUpSigningBytes(accountId, intent));
  return {
    ...intent,
    publicKey: device.key,
    signature: normalizeFollowUpSignature(Uint8Array.from(signed).buffer),
  };
}
