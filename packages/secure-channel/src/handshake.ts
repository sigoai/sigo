import { ascii8, type Bytes, concat, readAscii } from "./bytes.ts";
import { type Carrier, CarrierInbox } from "./carrier.ts";
import { AUTHENTICATION_TIMEOUT_MS, MAX_EARLY_PAYLOAD, MAX_HANDSHAKE_PAYLOAD } from "./limits.ts";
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

const SIGNATURE_SIZE = 64;
const INTENT_OFFSET = POINT_SIZE + SIGNATURE_SIZE;

export interface EnvironmentKey {
  environmentId: string;
  /** Certified P-256 ECDH public key, exportable as a raw SEC1 point. */
  publicKey: CryptoKey;
}

export interface DeviceSigner {
  /** Uncompressed P-256 ECDSA public key. */
  publicKey: Bytes;
  /** Sign with ECDSA-SHA256 and return the 64-byte WebCrypto signature. */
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
}

export interface ResponderOptions extends RekeyOptions {
  environmentKey: EnvironmentKey & { privateKey: CryptoKey };
  /** Look up existing trust. The encrypted transport acknowledgement gates credential redemption. */
  verifyDevice(publicKey: Bytes): DeviceAdmission | Promise<DeviceAdmission>;
  /** Only register bounded reads and subscription intents that are safe to repeat. */
  earlyOperations?: ReadonlyMap<
    string,
    (request: EarlyRequest) => Bytes | void | Promise<Bytes | void>
  >;
}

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

async function initialize(inbox: CarrierInbox, environment: EnvironmentKey) {
  if (
    environment.publicKey.algorithm.name !== "ECDH" ||
    (environment.publicKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256"
  ) {
    throw new Error("Invalid environment channel key.");
  }
  const [state, ephemeral] = await Promise.all([
    exportPoint(environment.publicKey).then((point) =>
      HandshakeState.create(environment.environmentId, point),
    ),
    generateEphemeral(),
    inbox.open(),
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
    const { state, ephemeral, point } = await initialize(inbox, environmentKey);
    await state.mixHash(point);
    await state.mixKey(await dh(ephemeral.privateKey, environmentKey.publicKey));
    const signature = await device.sign(state.signatureInput(deviceKey, intent));
    if (signature.length !== SIGNATURE_SIZE) throw new Error("Invalid device signature length.");
    const encrypted = await state.encryptAndHash(concat(deviceKey, signature, intent));
    await inbox.writable();
    await inbox.send(concat(point, encrypted));

    const frame = await inbox.next();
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
  if (!parsed || admission !== "trusted") return { reply: new Uint8Array(), peerDevice };
  const handle = options.earlyOperations?.get(parsed.operation);
  const reply = await handle?.({
    ...parsed,
    devicePublicKey: devicePublicKey.slice(),
    replayable: true,
  });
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
    const { environmentKey } = options;
    const { state, ephemeral, point } = await initialize(inbox, environmentKey);
    const frame = await inbox.next();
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
