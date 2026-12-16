import { p256 } from "@noble/curves/nist.js";
import { fromHex, toHex } from "@sigo/golden-vectors/io";

import type { Bytes } from "../../src/bytes.ts";
import type { Carrier } from "../../src/carrier.ts";
import type { DeviceSigner } from "../../src/handshake.ts";

// Deterministic inputs for golden vectors: fixed P-256 scalars, RFC 6979 device signatures, and
// carriers that record every frame instead of delivering it, so each side can run in isolation.

export const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** Public fixtures: small fixed scalars, used solely for reproduction. */
export const SCALARS = {
  responderStatic: "0000000000000000000000000000000000000000000000000000000000000001",
  initiatorEphemeral: "0000000000000000000000000000000000000000000000000000000000000002",
  responderEphemeral: "0000000000000000000000000000000000000000000000000000000000000003",
  device: "0000000000000000000000000000000000000000000000000000000000000004",
} as const;

export function pointOf(scalar: string): Bytes {
  return new Uint8Array(p256.getPublicKey(fromHex(scalar), false));
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function ecdhPair(scalar: string): Promise<CryptoKeyPair> {
  const point = pointOf(scalar);
  const algorithm = { name: "ECDH", namedCurve: "P-256" };
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.importKey("raw", point, algorithm, true, []),
    crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: base64url(point.subarray(1, 33)),
        y: base64url(point.subarray(33)),
        d: base64url(fromHex(scalar)),
      },
      algorithm,
      false,
      ["deriveBits"],
    ),
  ]);
  return { publicKey, privateKey };
}

type GenerateKey = SubtleCrypto["generateKey"];

/** Serve ECDH key generation from the given scalars, in call order, while `run` is pending. */
export async function withEphemerals<T>(scalars: string[], run: () => Promise<T>): Promise<T> {
  const subtle = crypto.subtle;
  const original: GenerateKey = subtle.generateKey.bind(subtle);
  const queue = [...scalars];
  const replacement = async (...args: Parameters<GenerateKey>) => {
    const [algorithm] = args;
    if (typeof algorithm === "object" && algorithm.name === "ECDH") {
      const scalar = queue.shift();
      if (!scalar) throw new Error("No fixed ephemeral scalar left.");
      return ecdhPair(scalar);
    }
    return original(...args);
  };
  Object.defineProperty(subtle, "generateKey", { value: replacement, configurable: true });
  try {
    return await run();
  } finally {
    Reflect.deleteProperty(subtle, "generateKey");
  }
}

export function lowSSignature(message: Uint8Array, scalar: string): Bytes {
  return new Uint8Array(p256.sign(message, fromHex(scalar)));
}

export function highS(signature: Uint8Array): Bytes {
  const s = BigInt(`0x${toHex(signature.subarray(32))}`);
  const flipped = fromHex((P256_ORDER - s).toString(16).padStart(64, "0"));
  const result = new Uint8Array(64);
  result.set(signature.subarray(0, 32));
  result.set(flipped, 32);
  return result;
}

export interface RecordingSigner extends DeviceSigner {
  /** Every byte string passed to `sign`. */
  readonly inputs: Bytes[];
}

/** Deterministic device signer; `variant` controls the S form or corrupts the signed bytes. */
export function deviceSigner(
  scalar: string,
  variant: "low-s" | "high-s" | "wrong-message" = "low-s",
): RecordingSigner {
  const inputs: Bytes[] = [];
  return {
    publicKey: pointOf(scalar),
    inputs,
    sign: async (bytes) => {
      inputs.push(bytes.slice());
      const message = variant === "wrong-message" ? Uint8Array.of(...bytes, 0) : bytes;
      const signature = lowSSignature(message, scalar);
      return variant === "high-s" ? highS(signature) : signature;
    },
  };
}

/** Carrier that records sent frames and delivers peer frames on demand. */
export class ScriptedCarrier implements Carrier {
  readonly maxFrameSize: number = 64 * 1024;
  readonly sent: Bytes[] = [];
  #read = 0;
  #waiter: (() => void) | undefined;
  #message: ((bytes: Bytes) => void) | undefined;
  #close: ((reason?: unknown) => void) | undefined;

  async open(): Promise<void> {}
  async writable(): Promise<void> {}

  async send(bytes: Bytes): Promise<void> {
    this.sent.push(bytes.slice());
    this.#waiter?.();
  }

  /** Resolve with the next frame this side sends. */
  async nextSent(): Promise<Bytes> {
    while (this.#read >= this.sent.length)
      await new Promise<void>((resolve) => {
        this.#waiter = resolve;
      });
    const frame = this.sent[this.#read++];
    if (!frame) throw new Error("Missing sent frame.");
    return frame;
  }

  deliver(bytes: Uint8Array): void {
    if (!this.#message) throw new Error("No carrier listener.");
    this.#message(Uint8Array.from(bytes));
  }

  onMessage(listener: (bytes: Bytes) => void): () => void {
    this.#message = listener;
    return () => {
      this.#message = undefined;
    };
  }

  onClose(listener: (reason?: unknown) => void): () => void {
    this.#close = listener;
    return () => {
      this.#close = undefined;
    };
  }

  close(reason?: unknown): void {
    this.#close?.(reason);
  }
}
