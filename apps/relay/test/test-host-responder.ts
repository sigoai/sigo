import { randomBytes, randomUUID } from "node:crypto";

import {
  addDeviceCodeRedemptionSchema,
  CHANNEL_ENROLLMENT_INTENT,
  channelEnrollmentIntentSchema,
  channelGrantSchema,
} from "@sigo/access/contract";
import { Access, identifyChannelDevice } from "@sigo/access/server";
import {
  loadAccountLink,
  loadEnvironmentId,
  loadRelayIdentity,
  readAccountLinkStatus,
  readEnvironmentChannelKeys,
} from "@sigo/environment/server";
import {
  acceptResponder,
  type Carrier,
  type EarlyIntent,
  type Session,
  type Stream,
  type StreamOptions,
} from "@sigo/secure-channel";
import { z } from "zod";

import { TEST_HOST_PATHS } from "./test-host-paths.ts";

export const TEST_EARLY_INBOX_OPERATION = "/sigo.terminals.v1.InboxService/StreamInbox";

const responseHeadSchema = z.object({
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
});

export async function openTestChannelStream(
  session: Session,
  path: string,
  options: Omit<StreamOptions, "metadata">,
  input: { method: "POST"; body: unknown },
  signal?: AbortSignal,
): Promise<Stream> {
  signal?.throwIfAborted();
  const stream = session.openStream({
    ...options,
    metadata: encoder.encode(JSON.stringify({ path, method: input.method })),
  });
  const cancel = () => stream.reset();
  signal?.addEventListener("abort", cancel, { once: true });
  void stream.finished.then(() => signal?.removeEventListener("abort", cancel));
  try {
    await stream.send(encoder.encode(JSON.stringify(input.body)));
    stream.close();
    return stream;
  } catch (error) {
    stream.reset();
    throw error;
  }
}

export async function readTestChannelStream(stream: Stream, early = false) {
  const messages = stream.messages[Symbol.asyncIterator]();
  const first = await messages.next();
  if (first.done) throw new Error("Missing test channel response headers.");
  const delimiter = early ? first.value.indexOf(10) : first.value.length;
  if (delimiter < 0) throw new Error("Incomplete test channel response headers.");
  const head = responseHeadSchema.parse(decodeJson(first.value.subarray(0, delimiter)));
  const rest = first.value.subarray(delimiter + 1);
  return {
    head,
    body: {
      async *[Symbol.asyncIterator]() {
        if (rest.length) yield rest;
        for (let next = await messages.next(); !next.done; next = await messages.next()) {
          yield next.value;
        }
      },
    },
  };
}

export async function requestTestChannelSession(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
) {
  const stream = await openTestChannelStream(
    session,
    path,
    { priority: "control" },
    { method: "POST", body },
    signal,
  );
  try {
    const response = await readTestChannelStream(stream);
    let json = "";
    const textDecoder = new TextDecoder("utf-8", { fatal: true });
    for await (const chunk of response.body) json += textDecoder.decode(chunk, { stream: true });
    json += textDecoder.decode();
    return { ...response.head, body: json ? (JSON.parse(json) as unknown) : undefined };
  } finally {
    stream.reset();
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const routeSchema = z.object({
  path: z.string().max(512),
  method: z.enum(["POST", "UPGRADE"]).optional(),
});

const inboxRequestSchema = z.object({
  cursor: z.object({ generation: z.string(), seq: z.number().int().nonnegative() }).optional(),
});

function decodeJson(bytes: Uint8Array | undefined): unknown {
  if (!bytes) return undefined;
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    return undefined;
  }
}

async function readAllBytes(stream: Stream): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream.messages) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function sendJsonResponse(stream: Stream, status: number, body: unknown): Promise<void> {
  await stream.send(
    encoder.encode(JSON.stringify({ status, headers: { "content-type": "application/json" } })),
  );
  await stream.send(encoder.encode(JSON.stringify(body)));
  stream.close();
}

export interface TestHostResponder {
  readonly environmentId: string;
  readonly access: Access;
  acceptChannel(carrier: Carrier, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
}

/**
 * In-process Secure channel responder for Relay Worker seam tests: exercises real Noise NK
 * handshakes, certificate refresh, early-data Inbox resume, BootstrapGrant / ticket enrollment,
 * stream priority scheduling, and immediate revocation without importing the deleted TS daemon.
 */
export async function createTestHostResponder(directory: string): Promise<TestHostResponder> {
  const environmentId = loadEnvironmentId(directory);
  const identity = await loadRelayIdentity(directory);
  const access = new Access(directory, {
    environmentId,
    environmentKey: identity.publicKey,
    linkedAccount: () => loadAccountLink(directory),
    readLinkStatus: (link, signal) =>
      readAccountLinkStatus(link, environmentId, signal, identity.publicKey),
  });
  const generation = randomUUID();
  const inboxCursor = { generation, seq: 0 };
  const live = new Set<AbortController>();
  const shutdown = new AbortController();

  async function acceptChannel(carrier: Carrier, signal: AbortSignal): Promise<void> {
    const channel = new AbortController();
    const lifetime = AbortSignal.any([shutdown.signal, channel.signal, signal]);
    const stopCarrier = carrier.onClose(() => channel.abort());
    const onAbort = () => carrier.close(lifetime.reason);
    lifetime.addEventListener("abort", onAbort, { once: true });
    live.add(channel);

    let unwatch = () => {};
    try {
      let device: ReturnType<typeof identifyChannelDevice> | undefined;
      let trusted = false;
      let early: EarlyIntent | undefined;
      let commitment: string | undefined;
      let challenge: string | undefined;
      let pendingReceipt: string | undefined;
      let approvalGranted = false;
      let authenticated = false;

      const trust = (current: { id: string }) => {
        unwatch();
        const revoked = new AbortController();
        const onRevoked = () => channel.abort(revoked.signal.reason);
        revoked.signal.addEventListener("abort", onRevoked, { once: true });
        const unsubscribe = access.watchAccessSession({ deviceId: current.id }, revoked);
        unwatch = () => {
          revoked.signal.removeEventListener("abort", onRevoked);
          unsubscribe();
        };
        trusted = true;
      };

      const session = await acceptResponder(carrier, {
        async selectEnvironmentKey(selector) {
          const { current, previous } = await readEnvironmentChannelKeys({
            directory,
            environmentId,
            identity,
          });
          const encoded = Buffer.from(selector).toString("base64url");
          const selected = [current, previous].find(
            (candidate) =>
              candidate?.certificate.publicKey === encoded &&
              candidate.certificate.notAfter > Date.now(),
          );
          return selected
            ? { environmentKey: { ...selected, environmentId } }
            : { certificate: encoder.encode(JSON.stringify(current.certificate)) };
        },
        verifyDevice(publicKey) {
          device = identifyChannelDevice(publicKey);
          const admission = access.channelDeviceTrust(device.id);
          if (admission === "trusted") trust(device);
          return admission === "reject" ? "untrusted" : admission;
        },
        replyToDevice(_publicKey, admission, intent) {
          if (admission === "trusted") {
            if (intent?.operation === TEST_EARLY_INBOX_OPERATION) early = intent;
            return encoder.encode(JSON.stringify({ status: "trusted" }));
          }
          if (intent?.operation === CHANNEL_ENROLLMENT_INTENT) {
            const parsed = channelEnrollmentIntentSchema.safeParse(decodeJson(intent.payload));
            if (parsed.success) {
              commitment = parsed.data.commitment;
              challenge = randomBytes(32).toString("base64url");
            }
          }
          return encoder.encode(JSON.stringify({ status: "untrusted", challenge }));
        },
      });

      const identityInfo = device;
      const publicKey = session.peerDevice?.publicKey;
      if (!identityInfo || !publicKey) return;

      void session.authenticated.then(
        () => {
          authenticated = true;
        },
        () => {},
      );

      if (early && trusted) {
        const parsed = inboxRequestSchema.safeParse(decodeJson(early.payload));
        const sameCursor =
          parsed.success &&
          parsed.data.cursor?.generation === inboxCursor.generation &&
          parsed.data.cursor.seq === inboxCursor.seq;
        const earlyStream = session.openStream({
          metadata: encoder.encode(JSON.stringify({ path: TEST_EARLY_INBOX_OPERATION })),
          priority: "metadata",
          compressible: true,
        });
        const head = JSON.stringify({
          status: 200,
          headers: { "content-type": "application/x-ndjson" },
        });
        void (async () => {
          try {
            if (sameCursor) {
              await earlyStream.send(
                encoder.encode(
                  `${head}\n${JSON.stringify({ kind: "caught-up", cursor: inboxCursor })}\n`,
                ),
              );
            } else {
              await earlyStream.send(
                encoder.encode(
                  `${head}\n${JSON.stringify({
                    kind: "snapshot",
                    cursor: inboxCursor,
                    inbox: { entries: [], fallback: [] },
                  })}\n`,
                ),
              );
              await earlyStream.send(
                encoder.encode(`${JSON.stringify({ kind: "caught-up", cursor: inboxCursor })}\n`),
              );
            }
          } catch {
            earlyStream.reset();
          }
        })();
      }

      session.onStream((stream) => {
        void session.authenticated
          .then(async () => {
            const route = routeSchema.safeParse(decodeJson(stream.options.metadata));
            if (!route.success) {
              await sendJsonResponse(stream, 400, { error: "invalid_request" });
              return;
            }
            const body = decodeJson(await readAllBytes(stream));
            const path = route.data.path;

            if (path === TEST_HOST_PATHS.approval) {
              if (approvalGranted) {
                await sendJsonResponse(stream, 200, { state: "approved" });
                return;
              }
              if (!authenticated || !pendingReceipt) {
                await sendJsonResponse(stream, 200, { state: "expired" });
                return;
              }
              const result = access.approvalStatus(pendingReceipt);
              if (result.state === "approved" && !trusted) {
                trust(identityInfo);
                approvalGranted = true;
                const consumed = pendingReceipt;
                pendingReceipt = undefined;
                access.clearApprovalReceipt(consumed);
              }
              await sendJsonResponse(stream, 200, result);
              return;
            }

            if (path === TEST_HOST_PATHS.ticket) {
              const parsed = addDeviceCodeRedemptionSchema.safeParse(body);
              if (!parsed.success || !authenticated || pendingReceipt) {
                await sendJsonResponse(stream, 403, { error: "invalid_ticket" });
                return;
              }
              const result = access.redeemAddDeviceCode(parsed.data, publicKey);
              if (result === "trusted") {
                if (!trusted) trust(identityInfo);
                await sendJsonResponse(stream, 200, { trusted: true });
              } else {
                await sendJsonResponse(stream, result === "update_client" ? 412 : 403, {
                  error: result,
                });
              }
              return;
            }

            if (path === TEST_HOST_PATHS.grant) {
              const parsed = channelGrantSchema.safeParse(body);
              if (
                !parsed.success ||
                !authenticated ||
                !challenge ||
                !commitment ||
                pendingReceipt ||
                trusted
              ) {
                await sendJsonResponse(stream, 403, { error: "invalid_grant" });
                return;
              }
              const proof = { publicKey, challenge, commitment };
              challenge = undefined;
              const result = await access.redeemChannelGrant(parsed.data, proof, lifetime);
              if (typeof result === "string") {
                await sendJsonResponse(stream, 403, { error: result });
              } else if ("pending" in result) {
                pendingReceipt = result.pending.receipt;
                await sendJsonResponse(stream, 202, {
                  pending: { expiresAt: result.pending.expiresAt },
                });
              } else {
                trust(identityInfo);
                await sendJsonResponse(stream, 200, result);
              }
              return;
            }

            if (!trusted) {
              await sendJsonResponse(stream, 401, { error: "session_required" });
              return;
            }

            if (path === TEST_HOST_PATHS.devices) {
              await sendJsonResponse(stream, 200, { devices: access.listDevices() });
              return;
            }

            await sendJsonResponse(stream, 404, { error: "not_found" });
          })
          .catch(() => {
            stream.reset();
          });
      });

      await session.closed;
    } catch {
      // Channel closed or aborted by peer/revocation.
    } finally {
      live.delete(channel);
      unwatch();
      stopCarrier();
      lifetime.removeEventListener("abort", onAbort);
    }
  }

  return {
    environmentId,
    access,
    acceptChannel,
    stop() {
      shutdown.abort();
      for (const channel of live) channel.abort();
      access.close();
      return Promise.resolve();
    },
  };
}
