import { toHex } from "@sigo/golden-vectors/io";

import { ascii, type Bytes, concat } from "../../src/bytes.ts";
import { negotiateInitiator, negotiateResponder } from "../../src/handshake.ts";
import { deviceSigner, pointOf, SCALARS, ScriptedCarrier, withEphemerals } from "./fixtures.ts";
import {
  HANDSHAKE_CASES,
  type HandshakeCase,
  negotiate,
  responderOptions,
  staticKey,
} from "./handshake-vectors.ts";

// Error and boundary vectors for the handshake and transport. Each names the base case whose keys
// and settings apply, the stage that consumes the input, and a language-neutral error code.

export type HandshakeErrorCode =
  | "decrypt_failed"
  | "invalid_flight_length"
  | "invalid_point"
  | "invalid_device_proof"
  | "device_rejected"
  | "invalid_certified_key_preface"
  | "channel_key_refresh"
  | "early_intent_too_large"
  | "invalid_rekey";

export function baseCase(name: string): HandshakeCase {
  const found = HANDSHAKE_CASES.find((item) => item.name === name);
  if (!found) throw new Error(`Unknown base case ${name}.`);
  return found;
}

function flipLast(bytes: Bytes): Bytes {
  const copy = bytes.slice();
  copy[copy.length - 1] = (copy[copy.length - 1] ?? 0) ^ 0x01;
  return copy;
}

/** Capture Flight 1 from an initiator whose signer corrupts the signed bytes. */
async function flightWithWrongProof(input: HandshakeCase): Promise<Bytes> {
  const carrier = new ScriptedCarrier();
  return withEphemerals([SCALARS.initiatorEphemeral], async () => {
    const pending = negotiateInitiator(carrier, {
      environmentKey: await staticKey(input.environmentId),
      device: deviceSigner(SCALARS.device, "wrong-message"),
      ...(input.earlyData && { earlyData: input.earlyData }),
    });
    const flight = await carrier.nextSent();
    carrier.close(new Error("Vector capture finished."));
    await pending.catch(() => {});
    return flight;
  });
}

/** The responder's answer to a Flight 1 whose selector names an unknown static key. */
async function refreshResponse(input: HandshakeCase, flight1: Bytes): Promise<Bytes> {
  const carrier = new ScriptedCarrier();
  const environmentKey = await staticKey(input.environmentId);
  return withEphemerals([SCALARS.responderEphemeral], async () => {
    const pending = negotiateResponder(carrier, responderOptions(input, environmentKey, []));
    carrier.deliver(flight1);
    const response = await carrier.nextSent();
    carrier.close(new Error("Vector capture finished."));
    await pending.catch(() => {});
    return response;
  });
}

async function transportError(
  name: string,
  description: string,
  build: (send: (bytes: Bytes) => Promise<Bytes>) => Promise<Bytes[]>,
  delivered: Bytes[],
) {
  const base = baseCase("early-data-with-rekey");
  const negotiation = await negotiate(base);
  const send = async (bytes: Bytes) => {
    await negotiation.initiator.transport.send(bytes);
    return negotiation.initiatorCarrier.nextSent();
  };
  const records = await build(send);
  return {
    name,
    description,
    stage: "responder-transport",
    base: base.name,
    i2r: records.map(toHex),
    delivered: delivered.map(toHex),
    error: "invalid_rekey" as HandshakeErrorCode,
  };
}

/** Error vectors as written to the file (JSON-compatible). */
export async function handshakeErrorVectors(): Promise<Record<string, unknown>[]> {
  const early = baseCase("early-data-with-rekey");
  const preface = baseCase("certified-key-preface");
  // Fixed ephemerals patch global WebCrypto, so negotiations run one at a time.
  const earlyRun = await negotiate(early);
  const prefaceRun = await negotiate(preface);
  const unknownSelector = concat(
    Uint8Array.of(2),
    pointOf("0000000000000000000000000000000000000000000000000000000000000005"),
    prefaceRun.flight1.subarray(66),
  );
  const responderFlight = (
    name: string,
    description: string,
    flight1: Bytes,
    error: HandshakeErrorCode,
    extra: Record<string, unknown> = {},
  ) => ({
    name,
    description,
    stage: "responder-flight1",
    base: early.name,
    flight1: toHex(flight1),
    error,
    ...extra,
  });
  const tamperedRecord = await transportError(
    "record-tampered",
    "A transport record whose tag was altered.",
    async (send) => [flipLast(await send(Uint8Array.of(0)))],
    [],
  );
  const replayed = await transportError(
    "record-replayed",
    "The same record delivered twice: the second uses the wrong implicit nonce.",
    async (send) => {
      const record = await send(Uint8Array.of(0));
      return [record, record];
    },
    [Uint8Array.of(0)],
  );
  return [
    responderFlight(
      "flight1-tampered",
      "Flight 1 with its last tag byte flipped.",
      flipLast(earlyRun.flight1),
      "decrypt_failed",
    ),
    responderFlight(
      "flight1-truncated",
      "Flight 1 one byte shorter than an empty early intent requires.",
      earlyRun.flight1.subarray(0, 65 + 16 + 65 + 64),
      "invalid_flight_length",
    ),
    responderFlight(
      "flight1-invalid-point",
      "Flight 1 whose ephemeral point starts with 0x05.",
      concat(Uint8Array.of(5), earlyRun.flight1.subarray(1)),
      "invalid_point",
    ),
    responderFlight(
      "flight1-wrong-environment",
      "A responder for Environment `vector-b` cannot decrypt Flight 1 bound to `vector-a`.",
      earlyRun.flight1,
      "decrypt_failed",
      { responderEnvironmentId: "vector-b" },
    ),
    responderFlight(
      "flight1-wrong-device-proof",
      "The device signature covers different bytes than the signature input.",
      await flightWithWrongProof(early),
      "invalid_device_proof",
    ),
    responderFlight(
      "device-rejected",
      "A valid proof from a device whose admission is `reject`.",
      earlyRun.flight1,
      "device_rejected",
      { admission: "reject" },
    ),
    {
      ...responderFlight(
        "certified-preface-missing",
        "A Host daemon responder requires the 0x02 selector preface.",
        earlyRun.flight1,
        "invalid_certified_key_preface",
      ),
      base: preface.name,
    },
    {
      name: "certificate-refresh",
      description:
        "The selector names an unknown key: the responder answers 0x02 and a replacement certificate instead of Flight 2, and the initiator raises a key refresh.",
      stage: "responder-flight1",
      base: preface.name,
      flight1: toHex(unknownSelector),
      response: toHex(await refreshResponse(preface, unknownSelector)),
      certificate: toHex(ascii('{"replacement":true}')),
      error: "channel_key_refresh",
    },
    {
      name: "flight2-tampered",
      description: "Flight 2 with its last tag byte flipped.",
      stage: "initiator-flight2",
      base: early.name,
      flight2: toHex(flipLast(earlyRun.flight2)),
      error: "decrypt_failed",
    },
    {
      name: "flight2-truncated",
      description: "Flight 2 shorter than a point and a tag.",
      stage: "initiator-flight2",
      base: early.name,
      flight2: toHex(earlyRun.flight2.subarray(0, 65 + 15)),
      error: "invalid_flight_length",
    },
    {
      name: "early-payload-too-large",
      description: "An early payload of 1,025 bytes is rejected before anything is sent.",
      stage: "initiator-input",
      base: early.name,
      earlyData: { operation: "read", payload: toHex(new Uint8Array(1025)) },
      error: "early_intent_too_large",
    },
    await transportError(
      "rekey-before-record",
      "A rekey marker before any record under the current key.",
      async (send) => [await send(Uint8Array.of(1))],
      [],
    ),
    await transportError(
      "rekey-with-payload",
      "A rekey marker must be exactly one byte.",
      async (send) => [await send(Uint8Array.of(0)), await send(Uint8Array.of(1, 0))],
      [Uint8Array.of(0)],
    ),
    { ...tamperedRecord, error: "decrypt_failed" },
    { ...replayed, error: "decrypt_failed" },
  ];
}
