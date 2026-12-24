import type { ChannelDeviceSigner } from "@sigo/relay/channel-client";
import { derToDeviceSignature } from "@sigo/secure-channel/device-signature";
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

/** One key per Service and computer. */
export function deviceScope(serviceOrigin: string, environmentId: string): string {
  return `relay:${serviceOrigin}|${environmentId}`;
}

/** Hardware key alias: one per scope. */
async function aliasFor(scope: string) {
  return `sigo.device.${await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope)}`;
}

/**
 * Validate native boundary return value: uncompressed P-256 public key, known level, non-exportable private key; otherwise fail closed.
 * The only exception is the iOS simulator: without Secure Enclave, native falls back to a keychain software key (real devices never fall back).
 */
export type NativeDeviceSigner = DeviceSigner & ChannelDeviceSigner;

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
    // Native signatures use X9.62 DER; Access and the Secure channel expect low-S P1363 (r || s).
    sign: async (message) =>
      derToDeviceSignature(fromBase64(await DeviceKeyNative.sign(alias, toBase64(message)))),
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

/** Delete the device key for a scope. The computer then sees this phone as a new device. */
export async function deleteDevice(scope: string): Promise<void> {
  await DeviceKeyNative.deleteKey(await aliasFor(scope));
}
