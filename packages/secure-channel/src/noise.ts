import { ascii, ascii8, type Bytes, concat, view } from "./bytes.ts";
import { CHANNEL_VERSION } from "./limits.ts";

export const POINT_SIZE = 65;
export const TAG_SIZE = 16;
export const ECDSA = { name: "ECDSA", hash: "SHA-256" } as const;
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
const EMPTY: Bytes = new Uint8Array();
const NOISE_NAME = "Noise_NK_P256_AESGCM_SHA256";

export async function importPoint(bytes: Bytes, name: "ECDH" | "ECDSA"): Promise<CryptoKey> {
  if (bytes.length !== POINT_SIZE || bytes[0] !== 4) throw new Error("Invalid P-256 point.");
  return crypto.subtle.importKey(
    "raw",
    bytes,
    { name, namedCurve: "P-256" },
    false,
    name === "ECDSA" ? ["verify"] : [],
  );
}

export async function exportPoint(key: CryptoKey): Promise<Bytes> {
  const bytes = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  if (bytes.length !== POINT_SIZE || bytes[0] !== 4) throw new Error("Invalid P-256 point.");
  return bytes;
}

export function generateEphemeral(): Promise<{ publicKey: CryptoKey; privateKey: CryptoKey }> {
  return crypto.subtle.generateKey(ECDH, false, ["deriveBits"]);
}

export async function dh(privateKey: CryptoKey, publicKey: CryptoKey): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256),
  );
}

async function hash(bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

async function noiseHkdf(salt: Bytes, input: Bytes): Promise<[Bytes, Bytes]> {
  const inputKey = await crypto.subtle.importKey("raw", input, "HKDF", false, ["deriveBits"]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: EMPTY },
      inputKey,
      512,
    ),
  );
  return [bits.slice(0, 32), bits.slice(32, 64)];
}

async function importCipher(key: Bytes): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function nonce(sequence: number): Bytes {
  const iv = new Uint8Array(12);
  const data = view(iv);
  data.setUint32(4, Math.floor(sequence / 0x100000000));
  data.setUint32(8, sequence % 0x100000000);
  return iv;
}

export class CipherState {
  #key: CryptoKey;
  #sequence = 0;

  static async create(bytes: Bytes): Promise<CipherState> {
    return new CipherState(await importCipher(bytes));
  }

  private constructor(key: CryptoKey) {
    this.#key = key;
  }

  async seal(bytes: Bytes, additionalData: Bytes = EMPTY): Promise<Bytes> {
    return this.#crypt("encrypt", bytes, additionalData);
  }

  async open(bytes: Bytes, additionalData: Bytes = EMPTY): Promise<Bytes> {
    return this.#crypt("decrypt", bytes, additionalData);
  }

  async #crypt(operation: "encrypt" | "decrypt", bytes: Bytes, additionalData: Bytes) {
    if (!Number.isSafeInteger(this.#sequence)) throw new Error("Noise message counter exhausted.");
    const iv = nonce(this.#sequence);
    const output = await crypto.subtle[operation](
      { name: "AES-GCM", iv, additionalData, tagLength: 128 },
      this.#key,
      bytes,
    );
    this.#sequence += 1;
    return new Uint8Array(output);
  }

  async rekey(): Promise<void> {
    const iv = new Uint8Array(12);
    iv.fill(0xff, 4);
    const material = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, tagLength: 128 },
      this.#key,
      new Uint8Array(32),
    );
    this.#key = await importCipher(new Uint8Array(material, 0, 32));
  }
}

export class HandshakeState {
  #key?: CipherState;
  #chainKey: Bytes;
  #hash: Bytes;

  private constructor(initial: Bytes) {
    this.#hash = initial;
    this.#chainKey = initial;
  }

  static async create(environmentId: string, responderStatic: Bytes): Promise<HandshakeState> {
    const initial = new Uint8Array(32);
    initial.set(ascii(NOISE_NAME));
    const state = new HandshakeState(initial);
    await state.mixHash(
      concat(
        ascii("Sigo secure channel"),
        Uint8Array.of(0, 0, CHANNEL_VERSION),
        ascii8(environmentId, 255),
      ),
    );
    await state.mixHash(responderStatic);
    return state;
  }

  async mixHash(bytes: Bytes): Promise<void> {
    this.#hash = await hash(concat(this.#hash, bytes));
  }

  async mixKey(secret: Bytes): Promise<void> {
    const [chainKey, key] = await noiseHkdf(this.#chainKey, secret);
    this.#chainKey = chainKey;
    this.#key = await CipherState.create(key);
  }

  signatureInput(deviceKey: Bytes, intent: Bytes): Bytes {
    return concat(
      ascii("Sigo secure channel device proof"),
      Uint8Array.of(0),
      this.#hash,
      deviceKey,
      intent,
    );
  }

  async encryptAndHash(bytes: Bytes): Promise<Bytes> {
    if (!this.#key) throw new Error("Handshake cipher is not initialized.");
    const encrypted = await this.#key.seal(bytes, this.#hash);
    await this.mixHash(encrypted);
    return encrypted;
  }

  async decryptAndHash(encrypted: Bytes): Promise<Bytes> {
    if (!this.#key) throw new Error("Handshake cipher is not initialized.");
    const bytes = await this.#key.open(encrypted, this.#hash);
    await this.mixHash(encrypted);
    return bytes;
  }

  async split(): Promise<[CipherState, CipherState]> {
    const [forwardKey, reverseKey] = await noiseHkdf(this.#chainKey, EMPTY);
    return Promise.all([CipherState.create(forwardKey), CipherState.create(reverseKey)]);
  }
}
