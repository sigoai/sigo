import { requireNativeModule } from "expo";

// Native device key module (iOS Secure Enclave / Android Keystore). Private keys are generated and signed
// inside hardware and never appear in JS or app memory; only public keys and signatures cross the bridge.
// Return values are external inputs at the native boundary and validated by src/environment/device-key.ts.

/** Hardware protection level for the key; simulatorKeychain when Secure Enclave is unavailable on Simulator. */
export type DeviceKeyLevel =
  | "secureEnclave"
  | "strongBox"
  | "trustedEnvironment"
  | "software"
  | "simulatorKeychain";

export interface NativeDeviceKey {
  /** Standard base64 of the uncompressed public key `04||X||Y` (65 bytes). */
  publicKey: string;
  level: DeviceKeyLevel;
  /** Result of attempting to export the private key natively; always false for hardware keys, true only for Simulator keychain fallback. */
  privateKeyExportable: boolean;
}

interface DeviceKeyModule {
  getKey(alias: string): Promise<NativeDeviceKey | null>;
  /** Returns existing key if present; native side locks so concurrent calls with the same alias never create duplicates. */
  getOrCreateKey(alias: string): Promise<NativeDeviceKey>;
  /** Deletes the key for good; an alias without a key is not an error. */
  deleteKey(alias: string): Promise<void>;
  /** Signs a base64 message with ECDSA P-256 / SHA-256 and returns X9.62 DER as base64. */
  sign(alias: string, message: string): Promise<string>;
}

export const DeviceKeyNative = requireNativeModule<DeviceKeyModule>("SigoDeviceKey");
