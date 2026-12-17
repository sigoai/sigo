import { toHex } from "@sigo/golden-vectors/io";

import { ascii, type Bytes } from "../../src/bytes.ts";
import {
  type EarlyIntent,
  type EarlyRequest,
  negotiateInitiator,
  negotiateResponder,
  type NegotiatedChannel,
  type ResponderOptions,
  type StaticEnvironmentKey,
} from "../../src/handshake.ts";
import { CLOSE, CREDIT, DATA, frame, OPEN, RESET } from "../../src/mux-frames.ts";
import {
  deviceSigner,
  ecdhPair,
  pointOf,
  SCALARS,
  ScriptedCarrier,
  withEphemerals,
} from "./fixtures.ts";

// Generator for `secure-channel/handshake.json`: Noise NK handshakes with fixed keys, followed by
// transport records in both directions (authentication acknowledgement, mux frames, rekey markers).

export const HANDSHAKE_VECTORS = "secure-channel/handshake.json";

type Direction = "i2r" | "r2i";
export type RecordStep =
  | { direction: Direction; plaintext: Bytes }
  | { direction: Direction; rekey: true };

export interface HandshakeCase {
  name: string;
  description: string;
  environmentId: string;
  certifiedKeyPreface: boolean;
  earlyData: EarlyIntent | null;
  reply: Bytes;
  rekeyAfterFrames: number;
  records: RecordStep[];
}

const u32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

const ACK = Uint8Array.of(0);
const open1 = frame(OPEN, 1, Uint8Array.of(2, 0, ...ascii('{"path":"/api/inbox"}')));
const data1 = frame(DATA, 1, Uint8Array.of(3, ...u32(2), ...u32(2), ...ascii("{}")));
const credit1 = frame(CREDIT, 1, Uint8Array.of(1, ...u32(11)));
const reply1 = frame(DATA, 1, Uint8Array.of(3, ...u32(5), ...u32(5), ...ascii("hello")));

export const HANDSHAKE_CASES: HandshakeCase[] = [
  {
    name: "early-data-with-rekey",
    description:
      "Early intent `read` with payload 1020 and reply a0b0; both directions rotate after two records.",
    environmentId: "vector-a",
    certifiedKeyPreface: false,
    earlyData: { operation: "read", payload: Uint8Array.of(0x10, 0x20) },
    reply: Uint8Array.of(0xa0, 0xb0),
    rekeyAfterFrames: 2,
    records: [
      { direction: "i2r", plaintext: ACK },
      { direction: "i2r", plaintext: open1 },
      { direction: "i2r", rekey: true },
      { direction: "i2r", plaintext: data1 },
      { direction: "r2i", plaintext: credit1 },
      { direction: "r2i", plaintext: reply1 },
      { direction: "r2i", rekey: true },
      { direction: "r2i", plaintext: frame(CLOSE, 1) },
      { direction: "i2r", plaintext: frame(CLOSE, 1) },
      { direction: "i2r", rekey: true },
      { direction: "i2r", plaintext: frame(RESET, 3) },
    ],
  },
  {
    name: "no-early-data",
    description: "Absent early intent (one zero byte) and an empty reply.",
    environmentId: "env-01HZX7",
    certifiedKeyPreface: false,
    earlyData: null,
    reply: new Uint8Array(),
    rekeyAfterFrames: 4096,
    records: [
      { direction: "i2r", plaintext: ACK },
      { direction: "r2i", plaintext: frame(OPEN, 2, Uint8Array.of(0, 0)) },
      { direction: "i2r", plaintext: frame(RESET, 2) },
    ],
  },
  {
    name: "maximum-early-payload",
    description: "Early payload of 1,024 bytes, operation of 63 bytes, and a reply of 2,048 bytes.",
    environmentId: "e".repeat(255),
    certifiedKeyPreface: false,
    earlyData: {
      operation: "o".repeat(63),
      payload: Uint8Array.from({ length: 1024 }, (_, index) => index % 251),
    },
    reply: Uint8Array.from({ length: 2048 }, (_, index) => (index * 7) % 256),
    rekeyAfterFrames: 1,
    records: [
      { direction: "i2r", plaintext: ACK },
      { direction: "i2r", rekey: true },
      { direction: "i2r", plaintext: open1 },
    ],
  },
  {
    name: "certified-key-preface",
    description:
      "Host daemon carrier profile: Flight 1 is prefixed with 0x02 and the selected static point.",
    environmentId: "vector-a",
    certifiedKeyPreface: true,
    earlyData: {
      operation: "/sigo.terminals.v1.InboxService/StreamInbox",
      payload: Uint8Array.of(0x10, 0x01),
    },
    reply: new Uint8Array(),
    rekeyAfterFrames: 4096,
    records: [{ direction: "i2r", plaintext: ACK }],
  },
];

export async function staticKey(environmentId: string): Promise<StaticEnvironmentKey> {
  return { environmentId, ...(await ecdhPair(SCALARS.responderStatic)) };
}

export function responderOptions(
  input: HandshakeCase,
  environmentKey: StaticEnvironmentKey,
  requests: EarlyRequest[],
  admission: "trusted" | "reject" = "trusted",
): ResponderOptions {
  const admissionOptions = {
    rekeyAfterFrames: input.rekeyAfterFrames,
    verifyDevice: () => admission,
    earlyOperations: new Map(
      input.earlyData
        ? [
            [
              input.earlyData.operation,
              (request: EarlyRequest) => {
                requests.push(request);
                return input.reply.length ? input.reply : undefined;
              },
            ],
          ]
        : [],
    ),
  };
  if (!input.certifiedKeyPreface) return { ...admissionOptions, environmentKey };
  const point = pointOf(SCALARS.responderStatic);
  return {
    ...admissionOptions,
    selectEnvironmentKey: (selector) =>
      toHex(selector) === toHex(point)
        ? { environmentKey }
        : { certificate: ascii('{"replacement":true}') },
  };
}

export interface Negotiation {
  flight1: Bytes;
  flight2: Bytes;
  signatureInput: Bytes;
  initiator: NegotiatedChannel;
  responder: NegotiatedChannel;
  initiatorCarrier: ScriptedCarrier;
  responderCarrier: ScriptedCarrier;
}

/** Run both sides with fixed ephemerals: the initiator consumes its scalar before the responder. */
export async function negotiate(input: HandshakeCase): Promise<Negotiation> {
  const signer = deviceSigner(SCALARS.device);
  const environmentKey = await staticKey(input.environmentId);
  const initiatorCarrier = new ScriptedCarrier();
  const responderCarrier = new ScriptedCarrier();
  return withEphemerals([SCALARS.initiatorEphemeral, SCALARS.responderEphemeral], async () => {
    const initiating = negotiateInitiator(initiatorCarrier, {
      environmentKey,
      device: signer,
      rekeyAfterFrames: input.rekeyAfterFrames,
      ...(input.earlyData && { earlyData: input.earlyData }),
      ...(input.certifiedKeyPreface && { requestCertificateRefresh: true }),
    });
    const flight1 = await initiatorCarrier.nextSent();
    const responding = negotiateResponder(
      responderCarrier,
      responderOptions(input, environmentKey, []),
    );
    responderCarrier.deliver(flight1);
    const flight2 = await responderCarrier.nextSent();
    initiatorCarrier.deliver(flight2);
    const [initiator, responder] = await Promise.all([initiating, responding]);
    const signatureInput = signer.inputs[0];
    if (!signatureInput) throw new Error("The device signer was not called.");
    return {
      flight1,
      flight2,
      signatureInput,
      initiator,
      responder,
      initiatorCarrier,
      responderCarrier,
    };
  });
}

export interface RecordVector {
  direction: Direction;
  kind: "data" | "rekey";
  nonce: number;
  plaintext: string;
  ciphertext: string;
}

/** Seal each step with the sending transport, capture the carrier frame, and check the receiver. */
export async function exchangeRecords(
  negotiation: Negotiation,
  steps: readonly RecordStep[],
): Promise<RecordVector[]> {
  const nonces = { i2r: 0, r2i: 0 };
  const vectors: RecordVector[] = [];
  for (const step of steps) {
    const fromInitiator = step.direction === "i2r";
    const sender = fromInitiator ? negotiation.initiator : negotiation.responder;
    const carrier = fromInitiator ? negotiation.initiatorCarrier : negotiation.responderCarrier;
    const receiver = fromInitiator ? negotiation.responderCarrier : negotiation.initiatorCarrier;
    let plaintext: Bytes;
    if ("rekey" in step) {
      if (!(await sender.transport.rotateIfDue?.())) throw new Error("Expected a rekey record.");
      plaintext = Uint8Array.of(1);
    } else {
      await sender.transport.send(step.plaintext);
      plaintext = step.plaintext;
    }
    const ciphertext = await carrier.nextSent();
    receiver.deliver(ciphertext);
    if (!("rekey" in step)) {
      const opened = await (
        fromInitiator ? negotiation.responder : negotiation.initiator
      ).transport.next();
      if (toHex(opened) !== toHex(plaintext)) throw new Error("Transport record mismatch.");
    }
    vectors.push({
      direction: step.direction,
      kind: "rekey" in step ? "rekey" : "data",
      nonce: nonces[step.direction]++,
      plaintext: toHex(plaintext),
      ciphertext: toHex(ciphertext),
    });
  }
  return vectors;
}

export async function handshakeCaseVector(input: HandshakeCase): Promise<Record<string, unknown>> {
  const negotiation = await negotiate(input);
  const records = await exchangeRecords(negotiation, input.records);
  return {
    name: input.name,
    description: input.description,
    environmentId: input.environmentId,
    certifiedKeyPreface: input.certifiedKeyPreface,
    earlyData: input.earlyData && {
      operation: input.earlyData.operation,
      payload: toHex(input.earlyData.payload),
    },
    reply: toHex(input.reply),
    rekeyAfterFrames: input.rekeyAfterFrames,
    signatureInput: toHex(negotiation.signatureInput),
    flight1: toHex(negotiation.flight1),
    flight2: toHex(negotiation.flight2),
    records,
  };
}
