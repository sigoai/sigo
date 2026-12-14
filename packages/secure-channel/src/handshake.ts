import { ascii8, type Bytes, concat, readAscii } from "./bytes.ts";
import { type Carrier, CarrierInbox } from "./carrier.ts";
import { DEVICE_SIGNATURE_SIZE, normalizeDeviceSignature } from "./device-signature.ts";
import { AUTHENTICATION_TIMEOUT_MS, MAX_EARLY_PAYLOAD, MAX_HANDSHAKE_PAYLOAD } from "./limits.ts";
import type { StreamOptions } from "./mux-frames.ts";
import {
  dh,
  ECDSA,
  exportPoint,
  generateEphemeral,
  HandshakeState,
  importPoint,
  POINT_SIZE,
  TAG_SIZE,
} from "./noise.ts";
import { noiseTransport, type RekeyOptions, type Transport, validateRekey } from "./transport.ts";

const CERTIFIED_KEY_PREFACE = 0x02;
const MAX_CERTIFICATE_BYTES = 1024;
const INTENT_OFFSET = POINT_SIZE + DEVICE_SIGNATURE_SIZE;

export interface EnvironmentKey {
  environmentId: string;
  /** Certified P-256 ECDH public key, exportable as a raw SEC1 point. */
  publicKey: CryptoKey;
}

export interface DeviceSigner {
  /** Uncompressed P-256 ECDSA public key. */
  publicKey: Bytes;
  /** Sign with ECDSA-SHA256 and return the 64-byte P1363 signature; the channel sends its low-S form. */
  sign(bytes: Bytes): Promise<Bytes>;
}

export interface EarlyIntent {
  operation: string;
  payload: Bytes;
}

export interface EarlyRequest extends EarlyIntent {
  devicePublicKey: Bytes;
  replayable: true;
}

export type DeviceAdmission = "trusted" | "untrusted" | "reject";

export interface InitiatorOptions extends RekeyOptions {
  environmentKey: EnvironmentKey;
  device: DeviceSigner;
  earlyData?: EarlyIntent;
  /** Select the certified key in the first flight and recognize a replacement certificate. */
  requestCertificateRefresh?: true;
}

export type StaticEnvironmentKey = EnvironmentKey & { privateKey: CryptoKey };

type KeySelection =
  | { environmentKey: StaticEnvironmentKey; selectEnvironmentKey?: never }
  | {
      environmentKey?: never;
      selectEnvironmentKey(
        selector: Bytes,
      ):
        | { environmentKey: StaticEnvironmentKey }
        | { certificate: Bytes }
        | Promise<{ environmentKey: StaticEnvironmentKey } | { certificate: Bytes }>;
    };

export class ChannelKeyRefresh extends Error {
  readonly certificate: Bytes;

  constructor(certificate: Bytes) {
    super("The channel requires a refreshed Environment key certificate.");
    this.name = "ChannelKeyRefresh";
    this.certificate = certificate;
  }
}

interface ResponderAdmission extends RekeyOptions {
  /** Clamp received messages for this stream before allocating any body buffer. */
  maxIncomingMessageBytes?: (stream: Readonly<StreamOptions>) => number;
  /** Look up existing trust. The encrypted transport acknowledgement gates credential redemption. */
  verifyDevice(publicKey: Bytes): DeviceAdmission | Promise<DeviceAdmission>;
  /** Channel-local reply after proof verification. The intent is signed but replayable. */
  replyToDevice?(
    publicKey: Bytes,
    admission: Exclude<DeviceAdmission, "reject">,
    intent?: EarlyIntent,
  ): Bytes | void;
  /** Only register bounded reads and subscription intents that are safe to repeat. */
  earlyOperations?: ReadonlyMap<
    string,
    (request: EarlyRequest) => Bytes | void | Promise<Bytes | void>
  >;
}

export type ResponderOptions = KeySelection & ResponderAdmission;

export interface NegotiatedChannel {
  inbox: CarrierInbox;
  transport: Transport;
  reply: Bytes;
  peerDevice?: { publicKey: Bytes; admission: Exclude<DeviceAdmission, "reject"> };
}

function encodeEarly(intent?: EarlyIntent): Bytes {
  if (!intent) return Uint8Array.of(0);
  if (intent.payload.length > MAX_EARLY_PAYLOAD) throw new Error("Early intent is too large.");
  return concat(ascii8(intent.operation, 63), intent.payload);
}

function decodeEarly(encoded: Bytes): EarlyIntent | undefined {
  const length = encoded[0] ?? 0;
  if (length === 0 && encoded.length === 1) return undefined;
  const offset = 1 + length;
  if (length > 63 || offset > encoded.length || encoded.length - offset > MAX_EARLY_PAYLOAD) {
    throw new Error("Invalid early intent length.");
  }
  return { operation: readAscii(encoded.subarray(1, offset)), payload: encoded.slice(offset) };
}

async function initialize(environment: EnvironmentKey) {
  if (
    environment.publicKey.algorithm.name !== "ECDH" ||
    !("namedCurve" in environment.publicKey.algorithm) ||
    environment.publicKey.algorithm.namedCurve !== "P-256"
  ) {
    throw new Error("Invalid environment channel key.");
  }
  const [state, ephemeral] = await Promise.all([
    exportPoint(environment.publicKey).then((point) =>
      HandshakeState.create(environment.environmentId, point),
    ),
    generateEphemeral(),
  ]);
  return { state, ephemeral, point: await exportPoint(ephemeral.publicKey) };
}

function validateFlight(frame: Bytes, minPayload: number) {
  if (
    frame.length < POINT_SIZE + TAG_SIZE + minPayload ||
    frame.length > POINT_SIZE + TAG_SIZE + MAX_HANDSHAKE_PAYLOAD
  ) {
    throw new Error("Invalid Noise flight length.");
  }
}

async function runHandshake(
  carrier: Carrier,
  negotiate: (inbox: CarrierInbox) => Promise<NegotiatedChannel>,
): Promise<NegotiatedChannel> {
  const inbox = new CarrierInbox(carrier);
  const timer = setTimeout(
    () => inbox.close(new Error("Secure channel handshake timed out.")),
    AUTHENTICATION_TIMEOUT_MS,
  );
  try {
    return await Promise.race([
      negotiate(inbox),
      inbox.closed.then((error) => {
        throw error;
      }),
    ]);
  } catch (error) {
    inbox.close(error);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function negotiateInitiator(
  carrier: Carrier,
  options: InitiatorOptions,
): Promise<NegotiatedChannel> {
  return runHandshake(carrier, async (inbox) => {
    const threshold = validateRekey(options);
    const { environmentKey, device } = options;
    const intent = encodeEarly(options.earlyData);
    const deviceKey = device.publicKey.slice();
    if (deviceKey.length !== POINT_SIZE || deviceKey[0] !== 4)
      throw new Error("Invalid device public key.");
    await inbox.open();
    const { state, ephemeral, point } = await initialize(environmentKey);
    await state.mixHash(point);
    await state.mixKey(await dh(ephemeral.privateKey, environmentKey.publicKey));
    const signed = await device.sign(state.signatureInput(deviceKey, intent));
    if (signed.length !== DEVICE_SIGNATURE_SIZE)
      throw new Error("Invalid device signature length.");
    // ADR-0072: the Rust responder accepts only low-S signatures; WebCrypto may return either form.
    const signature = normalizeDeviceSignature(signed);
    const encrypted = await state.encryptAndHash(concat(deviceKey, signature, intent));
    await inbox.writable();
    const preface = options.requestCertificateRefresh
      ? concat(Uint8Array.of(CERTIFIED_KEY_PREFACE), await exportPoint(environmentKey.publicKey))
      : new Uint8Array();
    await inbox.send(concat(preface, point, encrypted));

    const frame = await inbox.next();
    if (options.requestCertificateRefresh && frame[0] === CERTIFIED_KEY_PREFACE) {
      if (frame.length < 2 || frame.length > MAX_CERTIFICATE_BYTES + 1)
        throw new Error("Invalid replacement certificate length.");
      throw new ChannelKeyRefresh(frame.slice(1));
    }
    validateFlight(frame, 0);
    const remotePoint = frame.slice(0, POINT_SIZE);
    const remoteEphemeral = await importPoint(remotePoint, "ECDH");
    await state.mixHash(remotePoint);
    await state.mixKey(await dh(ephemeral.privateKey, remoteEphemeral));
    const reply = await state.decryptAndHash(frame.slice(POINT_SIZE));
    const [outbound, inbound] = await state.split();
    return { inbox, transport: noiseTransport(inbox, outbound, inbound, threshold), reply };
  });
}

async function verifyInitial(state: HandshakeState, encrypted: Bytes, options: ResponderOptions) {
  // Capture h before DecryptAndHash mutates it.
  const signaturePrefix = state.signatureInput(new Uint8Array(), new Uint8Array());
  const payload = await state.decryptAndHash(encrypted);
  const devicePublicKey = payload.slice(0, POINT_SIZE);
  const key = await importPoint(devicePublicKey, "ECDSA");
  const signature = payload.slice(POINT_SIZE, INTENT_OFFSET);
  const intent = payload.slice(INTENT_OFFSET);
  if (
    !(await crypto.subtle.verify(
      ECDSA,
      key,
      signature,
      concat(signaturePrefix, devicePublicKey, intent),
    ))
  ) {
    throw new Error("Invalid device proof.");
  }
  const parsed = decodeEarly(intent);
  const admission = await options.verifyDevice(devicePublicKey.slice());
  if (admission !== "trusted" && admission !== "untrusted")
    throw new Error("Device admission rejected.");
  const peerDevice = { publicKey: devicePublicKey, admission };
  let earlyReply: Bytes | void = undefined;
  if (parsed && admission === "trusted") {
    const handle = options.earlyOperations?.get(parsed.operation);
    earlyReply = await handle?.({
      ...parsed,
      devicePublicKey: devicePublicKey.slice(),
      replayable: true,
    });
  }
  const reply = options.replyToDevice?.(devicePublicKey.slice(), admission, parsed) ?? earlyReply;
  if (!reply) return { reply: new Uint8Array(), peerDevice };
  if (reply.length > MAX_HANDSHAKE_PAYLOAD) throw new Error("Noise reply payload is too large.");
  return { reply: reply.slice(), peerDevice };
}

export function negotiateResponder(
  carrier: Carrier,
  options: ResponderOptions,
): Promise<NegotiatedChannel> {
  return runHandshake(carrier, async (inbox) => {
    const threshold = validateRekey(options);
    let frame: Bytes;
    let environmentKey: StaticEnvironmentKey;
    if (options.selectEnvironmentKey) {
      await inbox.open();
      const first = await inbox.next();
      if (first[0] !== CERTIFIED_KEY_PREFACE || first[1] !== 4 || first.length <= 1 + POINT_SIZE)
        throw new Error("Invalid certified key preface.");
      frame = first.slice(1 + POINT_SIZE);
      validateFlight(frame, INTENT_OFFSET + 1);
      const selected = await options.selectEnvironmentKey(first.slice(1, 1 + POINT_SIZE));
      if ("certificate" in selected) {
        if (
          selected.certificate.length === 0 ||
          selected.certificate.length > MAX_CERTIFICATE_BYTES
        )
          throw new Error("Invalid replacement certificate length.");
        await inbox.writable();
        await inbox.send(concat(Uint8Array.of(CERTIFIED_KEY_PREFACE), selected.certificate));
        throw await inbox.closed;
      }
      environmentKey = selected.environmentKey;
    } else {
      environmentKey = options.environmentKey;
      await inbox.open();
      frame = await inbox.next();
    }
    const { state, ephemeral, point } = await initialize(environmentKey);
    validateFlight(frame, INTENT_OFFSET + 1);
    const remotePoint = frame.slice(0, POINT_SIZE);
    const remoteEphemeral = await importPoint(remotePoint, "ECDH");
    await state.mixHash(remotePoint);
    await state.mixKey(await dh(environmentKey.privateKey, remoteEphemeral));
    const { reply, peerDevice } = await verifyInitial(state, frame.slice(POINT_SIZE), options);

    await state.mixHash(point);
    await state.mixKey(await dh(ephemeral.privateKey, remoteEphemeral));
    const encrypted = await state.encryptAndHash(reply);
    const [inbound, outbound] = await state.split();
    await inbox.writable();
    await inbox.send(concat(point, encrypted));
    return {
      inbox,
      transport: noiseTransport(inbox, outbound, inbound, threshold),
      reply: new Uint8Array(),
      peerDevice,
    };
  });
}
