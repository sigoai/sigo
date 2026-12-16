import { p256 } from "@noble/curves/nist.js";
import { committedVectors, fromHex, readVectors, toHex } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  derToDeviceSignature,
  DeviceSignatureError,
  isLowSDeviceSignature,
  normalizeDeviceSignature,
} from "../src/device-signature.ts";
import { SIGNATURE_VECTORS, signatureVectors } from "./golden/signature-vectors.ts";

const hex = z.string().regex(/^(?:[0-9a-f]{2})*$/);
const failure = z.enum(["invalid_encoding", "invalid_length", "out_of_range"]);
const fileSchema = z.object({
  publicKey: hex,
  conversions: z.array(
    z.object({ name: z.string(), message: hex, der: hex, inputHighS: z.boolean(), p1363: hex }),
  ),
  invalidDer: z.array(z.object({ name: z.string(), der: hex, error: failure })),
  normalizations: z.array(
    z.object({ name: z.string(), input: hex, output: hex.optional(), error: failure.optional() }),
  ),
  verification: z.array(
    z.object({ name: z.string(), message: hex, signature: hex, lowS: z.boolean() }),
  ),
});

function vectors() {
  return fileSchema.parse(readVectors(SIGNATURE_VECTORS));
}

function failureOf(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error: unknown) {
    return error instanceof DeviceSignatureError ? error.code : String(error);
  }
}

async function webCryptoVerifies(publicKey: string, message: string, signature: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    fromHex(publicKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    fromHex(signature),
    fromHex(message),
  );
}

describe("device signature golden vectors", () => {
  test("the committed file matches the generator", () => {
    const generated = signatureVectors();
    expect(committedVectors(SIGNATURE_VECTORS, generated)).toEqual(generated);
  });

  test("DER signatures convert to low-S P1363 that WebCrypto verifies", async () => {
    const { publicKey, conversions } = vectors();
    expect(conversions.filter(({ inputHighS }) => inputHighS)).toHaveLength(conversions.length / 2);
    for (const vector of conversions) {
      const signature = derToDeviceSignature(fromHex(vector.der));
      expect({ name: vector.name, p1363: toHex(signature) }).toEqual({
        name: vector.name,
        p1363: vector.p1363,
      });
      expect(isLowSDeviceSignature(signature)).toBe(true);
      expect(await webCryptoVerifies(publicKey, vector.message, vector.p1363)).toBe(true);
    }
  });

  test("low-S DER inputs match an independent DER encoder", () => {
    for (const vector of vectors().conversions.filter(({ inputHighS }) => !inputHighS))
      expect(toHex(p256.Signature.fromBytes(fromHex(vector.p1363)).toBytes("der"))).toBe(
        vector.der,
      );
  });

  test("malformed DER fails with its code", () => {
    for (const vector of vectors().invalidDer)
      expect({
        name: vector.name,
        error: failureOf(() => derToDeviceSignature(fromHex(vector.der))),
      }).toEqual({
        name: vector.name,
        error: vector.error,
      });
  });

  test("P1363 normalization flips high S and rejects out-of-range scalars", () => {
    const { normalizations } = vectors();
    const observed = normalizations.map(({ name, input }) => {
      const error = failureOf(() => normalizeDeviceSignature(fromHex(input)));
      return error
        ? { name, input, error }
        : { name, input, output: toHex(normalizeDeviceSignature(fromHex(input))) };
    });
    expect(observed).toEqual(normalizations);
  });

  test("only low-S signatures pass the strict check, while WebCrypto accepts both", async () => {
    const { publicKey, verification } = vectors();
    for (const vector of verification) {
      expect(isLowSDeviceSignature(fromHex(vector.signature))).toBe(vector.lowS);
      expect(await webCryptoVerifies(publicKey, vector.message, vector.signature)).toBe(true);
    }
  });
});
