import type { Bytes } from "./bytes.ts";

// Device signatures are 64-byte IEEE P1363 ECDSA P-256 values (r || s) with low S (ADR-0072).
// Secure Enclave and Android Keystore return X9.62 DER, which clients convert before use.
// WebCrypto may return either S, so every signer normalizes before sending a signature.

export const DEVICE_SIGNATURE_SIZE = 64;

const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_ORDER = ORDER >> 1n;

export type DeviceSignatureFailure = "invalid_encoding" | "invalid_length" | "out_of_range";

export class DeviceSignatureError extends Error {
  readonly code: DeviceSignatureFailure;

  constructor(code: DeviceSignatureFailure) {
    super(`Invalid device signature: ${code}.`);
    this.name = "DeviceSignatureError";
    this.code = code;
  }
}

function toBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function toScalar(value: bigint): Bytes {
  const bytes = new Uint8Array(32);
  for (let index = 31; index >= 0; index--) {
    bytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  return bytes;
}

function scalars(r: bigint, s: bigint): Bytes {
  if (r < 1n || r >= ORDER || s < 1n || s >= ORDER) throw new DeviceSignatureError("out_of_range");
  const signature = new Uint8Array(DEVICE_SIGNATURE_SIZE);
  signature.set(toScalar(r));
  signature.set(toScalar(s > HALF_ORDER ? ORDER - s : s), 32);
  return signature;
}

/** Return the low-S form of a P1363 signature, rejecting zero or out-of-range scalars. */
export function normalizeDeviceSignature(signature: Uint8Array): Bytes {
  if (signature.length !== DEVICE_SIGNATURE_SIZE) throw new DeviceSignatureError("invalid_length");
  return scalars(toBigInt(signature.subarray(0, 32)), toBigInt(signature.subarray(32)));
}

/** Whether a P1363 signature has in-range scalars and S at most half the group order. */
export function isLowSDeviceSignature(signature: Uint8Array): boolean {
  if (signature.length !== DEVICE_SIGNATURE_SIZE) return false;
  const r = toBigInt(signature.subarray(0, 32));
  const s = toBigInt(signature.subarray(32));
  return r >= 1n && r < ORDER && s >= 1n && s <= HALF_ORDER;
}

/** Read one minimally encoded, positive DER INTEGER of at most 33 bytes. */
function readInteger(der: Uint8Array, offset: number): [bigint, number] {
  const length = der[offset + 1];
  if (der[offset] !== 0x02 || length === undefined || length < 1 || length > 33)
    throw new DeviceSignatureError("invalid_encoding");
  const value = der.subarray(offset + 2, offset + 2 + length);
  const [first = 0, second = 0] = value;
  if (
    value.length !== length ||
    first & 0x80 ||
    (first === 0 && length > 1 && !(second & 0x80)) ||
    (length === 33 && first !== 0)
  )
    throw new DeviceSignatureError("invalid_encoding");
  return [toBigInt(value), offset + 2 + length];
}

/** Convert an X9.62 DER signature (SEQUENCE { r, s }) to the 64-byte low-S P1363 form. */
export function derToDeviceSignature(der: Uint8Array): Bytes {
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2)
    throw new DeviceSignatureError("invalid_encoding");
  const [r, next] = readInteger(der, 2);
  const [s, end] = readInteger(der, next);
  if (end !== der.length) throw new DeviceSignatureError("invalid_encoding");
  return scalars(r, s);
}
