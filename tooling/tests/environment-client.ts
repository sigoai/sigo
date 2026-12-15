import { CHANNEL_ENROLLMENT_INTENT } from "../../contexts/access/src/contract.ts";
// Node-side Secure channel client for isolated acceptance fixtures.
import { AccountApi } from "../../contexts/accounts/src/client.ts";
import {
  openChannelStream,
  openRelayCarrier,
  readChannelStream,
  requestChannelSession,
} from "../../contexts/relay/src/channel-client.ts";
import {
  channelAccessReplySchema,
  verifyChannelKeyCertificate,
  type ChannelKeyCertificate,
} from "../../contexts/relay/src/contract.ts";
import { openInitiator, type Session } from "../../packages/secure-channel/src/index.ts";
import {
  defaultProtoBackendRegistry,
  isProtoTestBackend,
  ProtoBackendNotImplementedError,
  protoEnvironmentFetch,
} from "./proto-backend/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface EnvironmentTarget {
  relay: URL;
  webOrigin: string;
  environmentId: string;
  pin: string;
  accountToken: string;
  account?: { service: URL; session: string };
  certificate?: ChannelKeyCertificate;
}

export type TestEnvironmentChannel = Session;

export async function openTestChannel(
  target: EnvironmentTarget,
  device: TestDevice,
  commitment?: string,
  lifetime?: AbortSignal,
) {
  const deadline = AbortSignal.timeout(15_000);
  const certificate = target.certificate ?? (await readCertificate(target, deadline));
  const key = await verifyChannelKeyCertificate(certificate, {
    environmentId: target.environmentId,
    identityPin: target.pin,
  });
  if (!key) throw new Error("Missing certified Environment channel key.");
  const { carrier } = openRelayCarrier(
    target.relay,
    target.environmentId,
    target.accountToken,
    lifetime ?? AbortSignal.timeout(180_000),
    (url, protocols) =>
      new WebSocket(url, {
        protocols,
        headers: { Origin: target.webOrigin },
      } as unknown as string[]),
  );
  const close = () => carrier.close();
  deadline.addEventListener("abort", close, { once: true });
  try {
    const session = await openInitiator(carrier, {
      environmentKey: { publicKey: key.publicKey, environmentId: target.environmentId },
      device,
      requestCertificateRefresh: true,
      ...(commitment && {
        earlyData: {
          operation: CHANNEL_ENROLLMENT_INTENT,
          payload: encoder.encode(JSON.stringify({ commitment })),
        },
      }),
    });
    const status = channelAccessReplySchema.parse(
      JSON.parse(decoder.decode(session.reply ?? new Uint8Array())),
    );
    await session.authenticated;
    return { session, status };
  } catch (error) {
    carrier.close();
    throw error;
  } finally {
    deadline.removeEventListener("abort", close);
  }
}

async function readCertificate(target: EnvironmentTarget, signal: AbortSignal) {
  if (!target.account) return;
  const { service, session } = target.account;
  const api = new AccountApi(service, { bearer: () => session });
  while (!signal.aborted) {
    const directory = await api.readEnvironments(signal);
    const certificate = directory.environments.find(
      ({ id }) => id === target.environmentId,
    )?.channelKeyCertificate;
    if (certificate) return certificate;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  signal.throwIfAborted();
}

export interface EnvironmentReply {
  status: number;
  body: unknown;
  /** The live, authenticated channel for subsequent requests on this connection. */
  session: TestEnvironmentChannel | undefined;
}

const fixtureChannel = Symbol("fixtureChannel");
interface ChannelContext {
  readonly [fixtureChannel]: TestEnvironmentChannel;
}

function channelFrom(input: unknown): TestEnvironmentChannel | undefined {
  if (input && typeof input === "object" && fixtureChannel in input)
    return (input as ChannelContext)[fixtureChannel];
}

export async function environmentRequest(
  target: EnvironmentTarget,
  path: string,
  body: unknown = {},
  session?: TestEnvironmentChannel | null,
): Promise<EnvironmentReply> {
  if (isProtoTestBackend()) {
    const reply = await defaultProtoBackendRegistry.dispatchDeviceRequest(
      target,
      path,
      body,
      session ?? channelFrom(body),
    );
    return {
      status: reply.status,
      body: reply.body,
      session: reply.session as TestEnvironmentChannel | undefined,
    };
  }
  let channel = session ?? channelFrom(body);
  if (!channel) {
    const temporary = await openTestChannel(target, await createDevice());
    channel = temporary.session;
    try {
      const reply = await requestChannelSession(channel, path, body, AbortSignal.timeout(15_000));
      return { status: reply.status, body: reply.body, session: undefined };
    } finally {
      channel.close();
    }
  }
  const reply = await requestChannelSession(channel, path, body, AbortSignal.timeout(15_000));
  return { status: reply.status, body: reply.body, session: channel };
}

export async function openTestStream(
  target: EnvironmentTarget,
  device: TestDevice | null,
  session: TestEnvironmentChannel | null,
  path: string,
  priority: "interactive-terminal" | "metadata" | "bulk",
  proof?: unknown,
) {
  if (isProtoTestBackend()) {
    throw new ProtoBackendNotImplementedError("openTestStream", path);
  }
  const controller = new AbortController();
  let dedicated: TestEnvironmentChannel | undefined;
  try {
    const channel =
      session ??
      channelFrom(proof) ??
      (device ? (dedicated = (await openTestChannel(target, device)).session) : undefined);
    if (!channel)
      return {
        head: { status: 401 },
        body: [],
        close: () => controller.abort(),
        send: () => Promise.reject(new Error("The fixture channel is unavailable.")),
      };
    const stream = await openChannelStream(
      channel,
      path,
      { priority },
      { method: "UPGRADE" },
      controller.signal,
    );
    const reply = await readChannelStream(stream);
    return {
      ...reply,
      close() {
        controller.abort();
        dedicated?.close();
      },
      send: (bytes: Uint8Array) => stream.send(new Uint8Array(bytes)),
    };
  } catch (error) {
    controller.abort();
    dedicated?.close();
    throw error;
  }
}

export async function environmentFetch(
  _target: EnvironmentTarget,
  path: string,
  body: string,
  session: TestEnvironmentChannel | null,
  signal: AbortSignal,
): Promise<{ response: Response; session: TestEnvironmentChannel }> {
  if (isProtoTestBackend()) {
    return protoEnvironmentFetch(path, body, session, signal);
  }
  if (!session) throw new Error("The fixture must open a Secure channel before sending requests.");
  const stream = await openChannelStream(
    session,
    path,
    { priority: "control" },
    {
      method: "POST",
      body: JSON.parse(body || "{}"),
    },
    signal,
  );
  const { head, body: chunks } = await readChannelStream(stream);
  const iterator = chunks[Symbol.asyncIterator]();
  const responseBody = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      const chunk = await iterator.next();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    async cancel() {
      stream.reset();
      await iterator.return?.();
    },
  });
  const empty = head.status === 204 || head.status === 205 || head.status === 304;
  if (empty) stream.reset();
  return {
    response: new Response(empty ? null : responseBody, {
      status: head.status,
      headers: { "content-type": head.headers["content-type"] ?? "application/json" },
    }),
    session,
  };
}

export async function environmentStream(
  target: EnvironmentTarget,
  path: string,
  body: unknown = {},
  session?: TestEnvironmentChannel | null,
): Promise<{ status: number; lines: AsyncGenerator; close(): void }> {
  if (isProtoTestBackend()) {
    return defaultProtoBackendRegistry.dispatchDeviceStream(
      target,
      path,
      body,
      session ?? channelFrom(body),
    );
  }
  const controller = new AbortController();
  const { response } = await environmentFetch(
    target,
    path,
    JSON.stringify(body),
    session ?? channelFrom(body) ?? null,
    AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
  );
  async function* lines() {
    let pending = "";
    const decode = new TextDecoder();
    const reader = response.body?.getReader();
    try {
      if (!reader) return;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decode.decode(chunk.value, { stream: true });
        for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
          yield JSON.parse(pending.slice(0, end)) as unknown;
          pending = pending.slice(end + 1);
        }
      }
    } finally {
      await reader?.cancel();
    }
  }
  return { status: response.status, lines: lines(), close: () => controller.abort() };
}

/** Associates the authenticated fixture channel with its request body. */
export async function readTestDeviceTrust(target: EnvironmentTarget, device: TestDevice) {
  const connection = await openTestChannel(target, device);
  connection.session.close();
  return connection.status.status;
}

export async function proveDevice(
  target: EnvironmentTarget,
  device: TestDevice,
  _purpose: string,
  session?: TestEnvironmentChannel | null,
) {
  if (session) return { [fixtureChannel]: session };
  const opened = await openTestChannel(target, device);
  return { [fixtureChannel]: opened.session };
}

export async function proveGrant(
  target: EnvironmentTarget,
  device: TestDevice,
  handshake?: GrantCommitment,
) {
  const { nonce, commitment } = handshake ?? (await commitGrant(device));
  const { session, status } = await openTestChannel(target, device, commitment);
  const challenge = "challenge" in status && status.challenge;
  if (!challenge && status.status !== "trusted") {
    session.close();
    throw new Error("The Environment did not issue an enrollment challenge.");
  }
  const prepared = { [fixtureChannel]: session, nonce, challenge: challenge || "" };
  Object.defineProperty(prepared, "challenge", { enumerable: false });
  return prepared;
}

/** Device: non-exportable P-256 signing key, matching the device key in browser IndexedDB. */
export async function createDevice() {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const key = { kty: "EC" as const, crv: "P-256" as const, x: jwk.x ?? "", y: jwk.y ?? "" };
  return {
    key,
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)),
    /** Signs an arbitrary message with the device private key (P1363), for clients that assemble proofs manually (e.g. QR flow). */
    async sign(message: Uint8Array) {
      return new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          keys.privateKey,
          new Uint8Array(message),
        ),
      );
    },
  };
}
export type TestDevice = Awaited<ReturnType<typeof createDevice>>;

/**
 * One-time nonce and its commitment generated by the device after pinning the Environment public key (`pin`) and before
 * fetching the grant challenge (written directly to the SIGO-35 / ADR-0002 spec without calling production code):
 * commitment = base64url(SHA-256(`Sigo verification commitment v1\n<device public key x>\n<device public key y>\n<nonce>`)).
 * The commitment is sent to the Environment with the challenge request, and the nonce is revealed at `/api/grant`;
 * swapping either the device key or the nonce after the challenge is issued fails to match the commitment.
 */
export async function commitGrant(device: TestDevice, nonce = randomToken()) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`Sigo verification commitment v1\n${device.key.x}\n${device.key.y}\n${nonce}`),
  );
  return { nonce, commitment: Buffer.from(digest).toString("base64url") };
}
export type GrantCommitment = Awaited<ReturnType<typeof commitGrant>>;

export function randomToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/**
 * Independently computes the verification code on the device side (written directly to the SIGO-35 / ADR-0002 spec without calling production code):
 * first 40 bits of SHA-256(`Sigo verification code v1\n<Environment public key>\n<device public key x>\n<device public key y>\n<grant challenge>\n<nonce>`),
 * mapped 5 bits at a time to `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` in a 4-4 group.
 */
export async function verificationCode(
  pin: string,
  key: TestDevice["key"],
  challenge: string,
  nonce: string,
) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(
        `Sigo verification code v1\n${pin}\n${key.x}\n${key.y}\n${challenge}\n${nonce}`,
      ),
    ),
  );
  let bits = 0n;
  for (const byte of digest.subarray(0, 5)) bits = (bits << 8n) | BigInt(byte);
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let code = "";
  for (let shift = 35n; shift >= 0n; shift -= 5n) code += alphabet[Number((bits >> shift) & 31n)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
