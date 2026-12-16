import { fromHex, toHex } from "@sigo/golden-vectors/io";

import { ascii, type Bytes, concat } from "../../src/bytes.ts";
import {
  derToDeviceSignature,
  DeviceSignatureError,
  normalizeDeviceSignature,
} from "../../src/device-signature.ts";
import { highS, lowSSignature, P256_ORDER, pointOf, SCALARS } from "./fixtures.ts";

// Generator for `secure-channel/device-signature.json`: DER to 64-byte low-S P1363 conversion,
// P1363 normalization, and verification inputs, all signed deterministically (RFC 6979).

export const SIGNATURE_VECTORS = "secure-channel/device-signature.json";

function derInteger(scalar: Uint8Array): Bytes {
  let start = 0;
  while (start < scalar.length - 1 && scalar[start] === 0) start++;
  const value = scalar.subarray(start);
  const body = (value[0] ?? 0) & 0x80 ? concat(Uint8Array.of(0), value) : value;
  return concat(Uint8Array.of(0x02, body.length), body);
}

export function derOf(signature: Uint8Array): Bytes {
  const body = concat(derInteger(signature.subarray(0, 32)), derInteger(signature.subarray(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
}

const scalarHex = (value: bigint) => value.toString(16).padStart(64, "0");

interface Sample {
  label: string;
  message: Bytes;
  signature: Bytes;
}

/** Deterministically find signatures whose scalars exercise each DER length rule. */
function samples(): Sample[] {
  const wanted: [string, (signature: Bytes) => boolean][] = [
    ["canonical", () => true],
    ["r-high-bit", (signature) => (signature[0] ?? 0) >= 0x80],
    ["r-short", (signature) => signature[0] === 0],
    ["s-short", (signature) => signature[32] === 0],
  ];
  const found = new Map<string, Sample>();
  for (let index = 0; found.size < wanted.length; index++) {
    if (index > 20_000) throw new Error("Unable to find signature samples.");
    const message = ascii(`sigo device proof ${index}`);
    const signature = lowSSignature(message, SCALARS.device);
    for (const [label, accepts] of wanted)
      if (!found.has(label) && accepts(signature)) found.set(label, { label, message, signature });
  }
  return wanted.flatMap(([label]) => found.get(label) ?? []);
}

function failureOf(run: () => unknown): string {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof DeviceSignatureError) return error.code;
    throw error;
  }
  throw new Error("Expected a device signature failure.");
}

export function signatureVectors(): Record<string, unknown> {
  const all = samples();
  const canonical = all[0];
  if (!canonical) throw new Error("Missing canonical sample.");
  const canonicalDer = derOf(canonical.signature);
  const conversions = all.flatMap(({ label, message, signature }) =>
    [false, true].map((high) => {
      const der = derOf(high ? highS(signature) : signature);
      return {
        name: `${label}${high ? "-high-s" : ""}`,
        message: toHex(message),
        der: toHex(der),
        inputHighS: high,
        p1363: toHex(derToDeviceSignature(der)),
      };
    }),
  );
  const rest = toHex(canonicalDer.subarray(2));
  const invalidDer = [
    { name: "wrong-sequence-tag", der: `31${toHex(canonicalDer.subarray(1))}` },
    { name: "sequence-length-mismatch", der: `30${(canonicalDer.length - 1).toString(16)}${rest}` },
    { name: "trailing-byte", der: `30${(canonicalDer.length - 1).toString(16)}${rest}00` },
    { name: "negative-integer", der: "3006020180020101" },
    { name: "non-minimal-leading-zero", der: "300702020001020101" },
    { name: "zero-r", der: "3006020100020101" },
    {
      name: "s-equals-order",
      der: toHex(derOf(fromHex(`${"00".repeat(31)}01${scalarHex(P256_ORDER)}`))),
    },
    { name: "integer-too-long", der: `3027022200${"7f".repeat(33)}020101` },
    { name: "empty", der: "" },
  ].map(({ name, der }) => ({
    name,
    der,
    error: failureOf(() => derToDeviceSignature(fromHex(der))),
  }));
  const normalizations = [
    { name: "low-s-unchanged", input: toHex(canonical.signature) },
    { name: "high-s-flipped", input: toHex(highS(canonical.signature)) },
    { name: "half-order-is-low", input: `${"00".repeat(31)}01${scalarHex(P256_ORDER >> 1n)}` },
    {
      name: "half-order-plus-one-is-high",
      input: `${"00".repeat(31)}01${scalarHex((P256_ORDER >> 1n) + 1n)}`,
    },
    { name: "zero-s", input: `${"00".repeat(31)}01${"00".repeat(32)}` },
    { name: "r-equals-order", input: `${scalarHex(P256_ORDER)}${"00".repeat(31)}01` },
    { name: "wrong-length", input: toHex(canonical.signature.subarray(1)) },
  ].map(({ name, input }) => {
    try {
      return { name, input, output: toHex(normalizeDeviceSignature(fromHex(input))) };
    } catch (error: unknown) {
      if (error instanceof DeviceSignatureError) return { name, input, error: error.code };
      throw error;
    }
  });
  const verification = [
    { name: "low-s", signature: toHex(canonical.signature), lowS: true },
    { name: "high-s", signature: toHex(highS(canonical.signature)), lowS: false },
  ].map(({ name, signature, lowS }) => ({
    name,
    signature,
    lowS,
    message: toHex(canonical.message),
  }));
  return {
    description:
      "Device signatures: ECDSA P-256 with SHA-256, 64-byte IEEE P1363 (r || s) with S <= n/2. Clients convert minimal X9.62 DER and flip high S to n - S. A strict verifier rejects `lowS: false`; WebCrypto accepts both.",
    publicKey: toHex(pointOf(SCALARS.device)),
    conversions,
    invalidDer,
    normalizations,
    verification,
  };
}
