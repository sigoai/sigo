import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { p256 } from "@noble/curves/nist.js";
import { DeviceSignatureError, isLowSDeviceSignature } from "@sigo/secure-channel/device-signature";
import { beforeEach, describe, expect, test, vi } from "vitest";

// Device key (ADR-0002): private keys are generated in Secure Enclave / Android Keystore and never leave hardware; JS only receives the public key and signatures.
// The native module acts as a stub matching platform behavior: keys are persisted by alias and signatures use X9.62 DER (SecKey and SHA256withECDSA format).
// Signatures are verified independently with node:crypto using the presented JWK (P1363), matching Access verification.

const native = vi.hoisted(() => ({
  keys: new Map<string, Uint8Array>(),
  report: { level: "secureEnclave", privateKeyExportable: false },
  overridePublicKey: undefined as Uint8Array | undefined,
  overrideDerSignature: undefined as Uint8Array | undefined,
}));

vi.mock("../../modules/device-key/index.ts", () => {
  const describeKey = (secret: Uint8Array) => ({
    publicKey: btoa(
      String.fromCharCode(...(native.overridePublicKey ?? p256.getPublicKey(secret, false))),
    ),
    ...native.report,
  });
  return {
    DeviceKeyNative: {
      getKey: async (alias: string) => {
        const secret = native.keys.get(alias);
        return secret ? describeKey(secret) : null;
      },
      getOrCreateKey: async (alias: string) => {
        const secret = native.keys.get(alias) ?? p256.utils.randomSecretKey();
        native.keys.set(alias, secret);
        return describeKey(secret);
      },
      deleteKey: async (alias: string) => {
        native.keys.delete(alias);
      },
      sign: async (alias: string, message: string) => {
        if (native.overrideDerSignature) {
          return btoa(String.fromCharCode(...native.overrideDerSignature));
        }
        const secret = native.keys.get(alias);
        if (!secret) throw new Error("missing key");
        const bytes = Uint8Array.from(atob(message), (char) => char.charCodeAt(0));
        return btoa(String.fromCharCode(...p256.sign(bytes, secret, { format: "der" })));
      },
    },
  };
});

const secure = vi.hoisted(() => ({ items: new Map<string, string>(), failWrites: false }));
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => secure.items.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    if (secure.failWrites) throw new Error("SecureStore unavailable");
    secure.items.set(key, value);
  },
}));

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, value: string) =>
    createHash("sha256").update(value).digest("hex"),
}));

const { deleteDevice, deviceKeyEnvironments, deviceScope, loadDevice, loadOrCreateDevice } =
  await import("./device-key.ts");

function verifies(key: object, message: Uint8Array, signature: Uint8Array) {
  const publicKey = createPublicKey({ key: { ...key }, format: "jwk" });
  return verify("sha256", message, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature);
}

const SCOPE = "relay:https://sigo.example|env-1";

beforeEach(() => {
  native.keys.clear();
  secure.items.clear();
  secure.failWrites = false;
  native.report = { level: "secureEnclave", privateKeyExportable: false };
  native.overridePublicKey = undefined;
  native.overrideDerSignature = undefined;
});

describe("硬件设备钥", () => {
  test("新建的设备钥签名是 P1363 格式，能用出示的公钥验过", async () => {
    const device = await loadOrCreateDevice(SCOPE);
    // Sign multiple times to cover DER encodings where r/s have leading 0x00 or fewer than 32 bytes.
    for (let index = 0; index < 64; index += 1) {
      const message = new TextEncoder().encode(`sigo-proof connect ${index}`);
      const signature = await device.sign(message);
      expect(signature).toHaveLength(64);
      expect(isLowSDeviceSignature(signature)).toBe(true);
      expect(verifies(device.key, message, signature)).toBe(true);
    }
  });

  test("同一作用域再次读取得到同一把钥，不同作用域各自一把", async () => {
    const first = await loadOrCreateDevice(SCOPE);
    expect((await loadDevice(SCOPE))?.key).toEqual(first.key);
    expect((await loadOrCreateDevice(SCOPE)).key).toEqual(first.key);
    expect((await loadOrCreateDevice("relay:https://sigo.example|env-2")).key).not.toEqual(
      first.key,
    );
  });

  test("deleting a scope's key leaves other scopes alone, and the next key is a new device", async () => {
    const first = await loadOrCreateDevice(SCOPE);
    const other = await loadOrCreateDevice("relay:https://sigo.example|env-2");
    await deleteDevice(SCOPE);
    expect(await loadDevice(SCOPE)).toBeUndefined();
    expect((await loadDevice("relay:https://sigo.example|env-2"))?.key).toEqual(other.key);
    expect((await loadOrCreateDevice(SCOPE)).key).not.toEqual(first.key);
    await expect(deleteDevice("relay:https://sigo.example|missing")).resolves.toBeUndefined();
  });

  test("the app knows which computers it holds keys for, per Service and without asking anyone", async () => {
    const service = "https://sigo.example";
    const other = "https://sigo.example:8443";
    await Promise.all([
      loadOrCreateDevice(deviceScope(service, "studio")),
      loadOrCreateDevice(deviceScope(service, "laptop")),
      loadOrCreateDevice(deviceScope(other, "studio")),
    ]);
    expect((await deviceKeyEnvironments(service)).toSorted()).toEqual(["laptop", "studio"]);

    // A key made before the app kept this record joins it on its next use.
    secure.items.clear();
    await loadDevice(deviceScope(service, "studio"));
    await loadDevice(deviceScope(service, "never-opened"));
    expect(await deviceKeyEnvironments(service)).toEqual(["studio"]);

    await deleteDevice(deviceScope(service, "studio"));
    expect(await deviceKeyEnvironments(service)).toEqual([]);
  });

  test("a key that cannot be recorded is not created, so sign-out never misses one", async () => {
    secure.failWrites = true;
    await expect(loadOrCreateDevice(deviceScope("https://sigo.example", "new"))).rejects.toThrow(
      "SecureStore unavailable",
    );
    expect(native.keys.size).toBe(0);
  });

  test("没有设备钥时 loadDevice 不会新建", async () => {
    expect(await loadDevice(SCOPE)).toBeUndefined();
    expect(native.keys.size).toBe(0);
  });

  test("原生报告私钥可导出时拒绝使用，只有模拟器的钥串回退例外", async () => {
    native.report = { level: "trustedEnvironment", privateKeyExportable: true };
    await expect(loadOrCreateDevice(SCOPE)).rejects.toThrow("Device key is exportable");

    native.report = { level: "simulatorKeychain", privateKeyExportable: true };
    const device = await loadOrCreateDevice(SCOPE);
    const message = new TextEncoder().encode("sigo-proof grant");
    expect(verifies(device.key, message, await device.sign(message))).toBe(true);
  });

  test("原生公钥不是未压缩 P-256 点时失败关闭", async () => {
    native.keys.set("ignored", new Uint8Array());
    native.report = { level: "quantumVault", privateKeyExportable: false };
    await expect(loadOrCreateDevice(SCOPE)).rejects.toThrow("Invalid device key");
  });

  test("matches every golden vector for Secure Enclave and Keystore DER to low-S P1363 conversion", async () => {
    const vectorsPath = fileURLToPath(
      new URL(
        "../../../../packages/golden-vectors/vectors/secure-channel/device-signature.json",
        import.meta.url,
      ),
    );
    const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as {
      publicKey: string;
      conversions: {
        name: string;
        message: string;
        der: string;
        inputHighS: boolean;
        p1363: string;
      }[];
      invalidDer: { name: string; der: string; error: string }[];
    };

    const hexToBytes = (hex: string) => {
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i += 1) {
        out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return out;
    };
    const bytesToHex = (bytes: Uint8Array) =>
      Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

    native.overridePublicKey = hexToBytes(vectors.publicKey);
    for (const level of ["secureEnclave", "strongBox"] as const) {
      native.keys.clear();
      native.report = { level, privateKeyExportable: false };
      const device = await loadOrCreateDevice(`${SCOPE}|${level}`);
      for (const vector of vectors.conversions) {
        native.overrideDerSignature = hexToBytes(vector.der);
        const message = hexToBytes(vector.message);
        const signature = await device.sign(message);
        expect(bytesToHex(signature), `${level}:${vector.name}`).toBe(vector.p1363);
        expect(isLowSDeviceSignature(signature), `${level}:${vector.name}`).toBe(true);
        expect(verifies(device.key, message, signature), `${level}:${vector.name}`).toBe(true);
      }
      for (const invalid of vectors.invalidDer) {
        native.overrideDerSignature = hexToBytes(invalid.der);
        await expect(
          device.sign(new Uint8Array([1, 2, 3])),
          `${level}:${invalid.name}`,
        ).rejects.toSatisfy(
          (err: unknown) => err instanceof DeviceSignatureError && err.code === invalid.error,
        );
      }
    }
  });
});
