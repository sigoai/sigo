import { committedVectors, fromHex, readVectors, toHex } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  ChannelKeyRefresh,
  type EarlyRequest,
  negotiateInitiator,
  negotiateResponder,
} from "../src/handshake.ts";
import type { Transport } from "../src/transport.ts";
import {
  deviceSigner,
  pointOf,
  SCALARS,
  ScriptedCarrier,
  withEphemerals,
} from "./golden/fixtures.ts";
import { type HandshakeErrorCode, handshakeErrorVectors } from "./golden/handshake-errors.ts";
import {
  HANDSHAKE_CASES,
  HANDSHAKE_VECTORS,
  type HandshakeCase,
  handshakeCaseVector,
  responderOptions,
  staticKey,
} from "./golden/handshake-vectors.ts";

const hex = z.string().regex(/^(?:[0-9a-f]{2})*$/);
const recordSchema = z.object({
  direction: z.enum(["i2r", "r2i"]),
  kind: z.enum(["data", "rekey"]),
  nonce: z.number().int().nonnegative(),
  plaintext: hex,
  ciphertext: hex,
});
const caseSchema = z.object({
  name: z.string(),
  environmentId: z.string(),
  certifiedKeyPreface: z.boolean(),
  earlyData: z.object({ operation: z.string(), payload: hex }).nullable(),
  reply: hex,
  rekeyAfterFrames: z.number().int().positive(),
  signatureInput: hex,
  flight1: hex,
  flight2: hex,
  records: z.array(recordSchema),
});
type CaseVector = z.infer<typeof caseSchema>;
const errorSchema = z.object({
  name: z.string(),
  stage: z.enum([
    "responder-flight1",
    "initiator-flight2",
    "initiator-input",
    "responder-transport",
  ]),
  base: z.string(),
  error: z.string(),
  flight1: hex.optional(),
  flight2: hex.optional(),
  response: hex.optional(),
  certificate: hex.optional(),
  responderEnvironmentId: z.string().optional(),
  admission: z.literal("reject").optional(),
  earlyData: z.object({ operation: z.string(), payload: hex }).optional(),
  i2r: z.array(hex).optional(),
  delivered: z.array(hex).optional(),
});
type ErrorVector = z.infer<typeof errorSchema>;
const keySchema = z.object({ scalar: hex, point: hex });
const fileSchema = z.object({
  keys: z.object({
    responderStatic: keySchema,
    initiatorEphemeral: keySchema,
    responderEphemeral: keySchema,
    device: keySchema,
  }),
  cases: z.array(caseSchema),
  errors: z.array(errorSchema),
});

function vectors() {
  return fileSchema.parse(readVectors(HANDSHAKE_VECTORS));
}

function caseVector(name: string): CaseVector {
  const found = vectors().cases.find((item) => item.name === name);
  if (!found) throw new Error(`Missing vector ${name}.`);
  return found;
}

/** Rebuild the handshake inputs from the committed vector rather than the generator. */
function inputOf(vector: CaseVector): HandshakeCase {
  return {
    name: vector.name,
    description: "",
    environmentId: vector.environmentId,
    certifiedKeyPreface: vector.certifiedKeyPreface,
    earlyData: vector.earlyData && {
      operation: vector.earlyData.operation,
      payload: fromHex(vector.earlyData.payload),
    },
    reply: fromHex(vector.reply),
    rekeyAfterFrames: vector.rekeyAfterFrames,
    records: [],
  };
}

const ERROR_MESSAGES: Partial<Record<HandshakeErrorCode, string>> = {
  invalid_flight_length: "Invalid Noise flight length.",
  invalid_point: "Invalid P-256 point.",
  invalid_device_proof: "Invalid device proof.",
  device_rejected: "Device admission rejected.",
  invalid_certified_key_preface: "Invalid certified key preface.",
  early_intent_too_large: "Early intent is too large.",
  invalid_rekey: "Invalid Noise rekey record.",
};

function codeOf(error: unknown): string {
  if (error instanceof ChannelKeyRefresh) return "channel_key_refresh";
  if (!(error instanceof Error)) return String(error);
  if (error.name === "OperationError") return "decrypt_failed";
  const found = Object.entries(ERROR_MESSAGES).find(([, message]) => message === error.message);
  return found ? found[0] : error.message;
}

function failure(pending: Promise<unknown>): Promise<string> {
  return pending.then(() => "no error", codeOf);
}

type RecordVector = CaseVector["records"][number];

/** Send this side's records and open the peer's, returning what this side observed. */
async function exchange(
  records: readonly RecordVector[],
  sending: RecordVector["direction"],
  transport: Transport,
  carrier: ScriptedCarrier,
): Promise<RecordVector[]> {
  const observed: RecordVector[] = [];
  for (const record of records) {
    if (record.direction === sending) {
      let sent = true;
      if (record.kind === "rekey") sent = (await transport.rotateIfDue?.()) ?? false;
      else await transport.send(fromHex(record.plaintext));
      observed.push({ ...record, ciphertext: sent ? toHex(await carrier.nextSent()) : "" });
    } else {
      carrier.deliver(fromHex(record.ciphertext));
      const plaintext = record.kind === "data" ? toHex(await transport.next()) : record.plaintext;
      observed.push({ ...record, plaintext });
    }
  }
  return observed;
}

async function replayInitiator(vector: CaseVector, variant: "low-s" | "high-s" = "low-s") {
  const input = inputOf(vector);
  const carrier = new ScriptedCarrier();
  return withEphemerals([SCALARS.initiatorEphemeral], async () => {
    const pending = negotiateInitiator(carrier, {
      environmentKey: await staticKey(input.environmentId),
      device: deviceSigner(SCALARS.device, variant),
      rekeyAfterFrames: input.rekeyAfterFrames,
      ...(input.earlyData && { earlyData: input.earlyData }),
      ...(input.certifiedKeyPreface && { requestCertificateRefresh: true }),
    });
    const flight1 = toHex(await carrier.nextSent());
    carrier.deliver(fromHex(vector.flight2));
    const { transport, reply } = await pending;
    const records = await exchange(vector.records, "i2r", transport, carrier);
    return { flight1, reply: toHex(reply), records };
  });
}

async function respond(vector: CaseVector, flight1: string, overrides: Partial<ErrorVector> = {}) {
  const input = inputOf(vector);
  const carrier = new ScriptedCarrier();
  const requests: EarlyRequest[] = [];
  const environmentKey = await staticKey(overrides.responderEnvironmentId ?? input.environmentId);
  const pending = negotiateResponder(
    carrier,
    responderOptions(input, environmentKey, requests, overrides.admission ?? "trusted"),
  );
  carrier.deliver(fromHex(flight1));
  return { carrier, requests, pending };
}

async function replayResponder(vector: CaseVector) {
  return withEphemerals([SCALARS.responderEphemeral], async () => {
    const { carrier, requests, pending } = await respond(vector, vector.flight1);
    const flight2 = toHex(await carrier.nextSent());
    const { transport, peerDevice } = await pending;
    const records = await exchange(vector.records, "r2i", transport, carrier);
    return {
      flight2,
      device: peerDevice && toHex(peerDevice.publicKey),
      earlyRequests: requests.map(({ operation, payload, replayable }) => ({
        operation,
        payload: toHex(payload),
        replayable,
      })),
      records,
    };
  });
}

function earlyIntent(vector: CaseVector) {
  return vector.earlyData
    ? { operation: vector.earlyData.operation, payload: fromHex(vector.earlyData.payload) }
    : undefined;
}

/** Feed the error vector to the stage it names and report the observed outcome. */
async function observeError(vector: ErrorVector) {
  const base = caseVector(vector.base);
  if (vector.stage === "initiator-input") {
    const pending = negotiateInitiator(new ScriptedCarrier(), {
      environmentKey: await staticKey(base.environmentId),
      device: deviceSigner(SCALARS.device),
      earlyData: {
        operation: vector.earlyData?.operation ?? "",
        payload: fromHex(vector.earlyData?.payload ?? ""),
      },
    });
    return { name: vector.name, error: await failure(pending) };
  }
  if (vector.stage === "initiator-flight2") {
    const carrier = new ScriptedCarrier();
    return withEphemerals([SCALARS.initiatorEphemeral], async () => {
      const early = earlyIntent(base);
      const pending = negotiateInitiator(carrier, {
        environmentKey: await staticKey(base.environmentId),
        device: deviceSigner(SCALARS.device),
        ...(early && { earlyData: early }),
      });
      await carrier.nextSent();
      carrier.deliver(fromHex(vector.flight2 ?? ""));
      return { name: vector.name, error: await failure(pending) };
    });
  }
  return withEphemerals([SCALARS.responderEphemeral], async () => {
    const flight1 = vector.stage === "responder-transport" ? base.flight1 : (vector.flight1 ?? "");
    const { carrier, pending } = await respond(base, flight1, vector);
    if (vector.error === "channel_key_refresh") {
      const response = toHex(await carrier.nextSent());
      carrier.close(new Error("Replay finished."));
      await pending.catch(() => {});
      return { name: vector.name, error: vector.error, response };
    }
    if (vector.stage === "responder-flight1")
      return { name: vector.name, error: await failure(pending) };
    await carrier.nextSent();
    const { transport } = await pending;
    for (const record of vector.i2r ?? []) carrier.deliver(fromHex(record));
    const delivered = [];
    while (delivered.length < (vector.delivered ?? []).length)
      delivered.push(toHex(await transport.next()));
    return { name: vector.name, error: await failure(transport.next()), delivered };
  });
}

function expectedError(vector: ErrorVector) {
  if (vector.error === "channel_key_refresh")
    return { name: vector.name, error: vector.error, response: vector.response };
  if (vector.stage === "responder-transport")
    return { name: vector.name, error: vector.error, delivered: vector.delivered ?? [] };
  return { name: vector.name, error: vector.error };
}

describe("secure channel handshake golden vectors", () => {
  test("the committed file matches the generator", async () => {
    const cases = [];
    for (const input of HANDSHAKE_CASES) cases.push(await handshakeCaseVector(input));
    const key = (scalar: string) => ({ scalar, point: toHex(pointOf(scalar)) });
    const generated = {
      description:
        "Secure channel v2 (packages/secure-channel/PROTOCOL.md): Noise_NK_P256_AESGCM_SHA256 handshakes with fixed scalars and deterministic RFC 6979 low-S device signatures, then transport records. Nonces count records per direction, including rekey markers.",
      keys: {
        responderStatic: key(SCALARS.responderStatic),
        initiatorEphemeral: key(SCALARS.initiatorEphemeral),
        responderEphemeral: key(SCALARS.responderEphemeral),
        device: key(SCALARS.device),
      },
      cases,
      errors: await handshakeErrorVectors(),
    };
    expect(committedVectors(HANDSHAKE_VECTORS, generated)).toEqual(generated);
  });

  test.each(HANDSHAKE_CASES.map(({ name }) => name))("initiator replays %s", async (name) => {
    const vector = caseVector(name);
    expect(await replayInitiator(vector)).toEqual({
      flight1: vector.flight1,
      reply: vector.reply,
      records: vector.records,
    });
  });

  test.each(HANDSHAKE_CASES.map(({ name }) => name))("responder replays %s", async (name) => {
    const vector = caseVector(name);
    expect(await replayResponder(vector)).toEqual({
      flight2: vector.flight2,
      device: vectors().keys.device.point,
      earlyRequests: vector.earlyData ? [{ ...vector.earlyData, replayable: true }] : [],
      records: vector.records,
    });
  });

  test("a high-S device signer still sends the low-S Flight 1", async () => {
    const vector = caseVector("early-data-with-rekey");
    expect((await replayInitiator(vector, "high-s")).flight1).toBe(vector.flight1);
  });

  test("the initiator raises a key refresh for a replacement certificate", async () => {
    const refresh = vectors().errors.find(({ name }) => name === "certificate-refresh");
    const base = caseVector("certified-key-preface");
    const carrier = new ScriptedCarrier();
    const error = await withEphemerals([SCALARS.initiatorEphemeral], async () => {
      const pending = negotiateInitiator(carrier, {
        environmentKey: await staticKey(base.environmentId),
        device: deviceSigner(SCALARS.device),
        requestCertificateRefresh: true,
      });
      await carrier.nextSent();
      carrier.deliver(fromHex(refresh?.response ?? ""));
      return pending.then(
        () => undefined,
        (reason: unknown) => reason,
      );
    });
    expect(error).toBeInstanceOf(ChannelKeyRefresh);
    expect(error instanceof ChannelKeyRefresh && toHex(error.certificate)).toBe(
      refresh?.certificate,
    );
  });

  test("every error vector fails with its code", async () => {
    const errors = vectors().errors;
    expect(errors.length).toBeGreaterThan(10);
    const observed = [];
    for (const vector of errors) observed.push(await observeError(vector));
    expect(observed).toEqual(errors.map(expectedError));
  });
});
