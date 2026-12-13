import type { ChannelDeviceSigner } from "@sigo/relay/channel-client";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";

import { DeviceKeyNative, type NativeDeviceKey } from "../../modules/device-key/index.ts";
import type { DeviceSigner } from "./connection.ts";

// Device key (ADR-0002): P-256 private keys are generated in iOS Secure Enclave / Android Keystore (StrongBox preferred)
// and are non-exportable; signing happens in hardware and JS only receives the public key and signatures. One key per scope (service and environment, i.e., per computer).

const LEVELS = new Set<string>([
  "secureEnclave",
  "strongBox",
  "trustedEnvironment",
  "software",
  "simulatorKeychain",
]);

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Hardware key alias: one per scope. */
async function aliasFor(scope: string) {
  return `sigo.device.${await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope)}`;
}

/** Read a DER INTEGER and return a fixed 32-byte big-endian value. */
function readInteger(der: Uint8Array, offset: number): [Uint8Array, number] {
  const length = der[offset + 1];
  if (der[offset] !== 0x02 || length === undefined || length < 1 || length > 33)
    throw new Error("Invalid device key signature");
  let value = der.subarray(offset + 2, offset + 2 + length);
  if (value.length !== length) throw new Error("Invalid device key signature");
  while (value.length > 32 && value[0] === 0) value = value.subarray(1);
  if (value.length > 32) throw new Error("Invalid device key signature");
  const fixed = new Uint8Array(32);
  fixed.set(value, 32 - value.length);
  return [fixed, offset + 2 + length];
}

/** Native signatures use X9.62 DER (SEQUENCE { r, s }); Access and WebCrypto expect r||s (P1363). */
function derToP1363(der: Uint8Array) {
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw new Error("Invalid device key signature");
  const [r, next] = readInteger(der, 2);
  const [s, end] = readInteger(der, next);
  if (end !== der.length) throw new Error("Invalid device key signature");
  const signature = new Uint8Array(64);
  signature.set(r);
  signature.set(s, 32);
  return signature;
}

/**
 * Validate native boundary return value: uncompressed P-256 public key, known level, non-exportable private key; otherwise fail closed.
 * The only exception is the iOS simulator: without Secure Enclave, native falls back to a keychain software key (real devices never fall back).
 */
type NativeDeviceSigner = DeviceSigner & ChannelDeviceSigner;

function signer(alias: string, native: NativeDeviceKey): NativeDeviceSigner {
  const publicKey = fromBase64(native.publicKey);
  if (publicKey.length !== 65 || publicKey[0] !== 0x04 || !LEVELS.has(native.level))
    throw new Error("Invalid device key");
  if (native.privateKeyExportable && native.level !== "simulatorKeychain")
    throw new Error("Device key is exportable");
  return {
    publicKey,
    key: {
      kty: "EC",
      crv: "P-256",
      x: base64url(publicKey.subarray(1, 33)),
      y: base64url(publicKey.subarray(33)),
    },
    sign: async (message) =>
      derToP1363(fromBase64(await DeviceKeyNative.sign(alias, toBase64(message)))),
  };
}

/** Read the device key for a scope (service and environment); returns undefined if absent without creating one. */
export async function loadDevice(scope: string): Promise<NativeDeviceSigner | undefined> {
  const alias = await aliasFor(scope);
  const existing = await DeviceKeyNative.getKey(alias);
  return existing ? signer(alias, existing) : undefined;
}

/** Read or create the device key. Key generation is immediately persisted so retries after a lost receipt still use the same registered device. */
export async function loadOrCreateDevice(scope: string): Promise<NativeDeviceSigner> {
  const existing = await loadDevice(scope);
  if (existing) return existing;
  const alias = await aliasFor(scope);
  return signer(alias, await DeviceKeyNative.getOrCreateKey(alias));
}
