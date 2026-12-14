import { randomBytes } from "node:crypto";

import {
  APPROVAL_LIFETIME_MS,
  CHANNEL_ENROLLMENT_INTENT,
  channelEnrollmentIntentSchema,
  type ChannelGrant,
  type ChannelTicket,
} from "@sigo/access/contract";
import { DeviceTrustRevoked, identifyChannelDevice } from "@sigo/access/server";
import type { EnvironmentChannelKey } from "@sigo/environment/server";
import { CHANNEL_PING_PATH, MOBILE_CHANNEL_IDLE_MS } from "@sigo/relay/contract";
import {
  acceptResponder,
  type Carrier,
  type EarlyIntent,
  type Session,
  type Stream,
} from "@sigo/secure-channel";

import {
  AccessUnavailable,
  SecureChannelInterrupted,
  type AccessAuthority,
} from "./access-authority.ts";
import type { ChannelCaller } from "./api-context.ts";
import {
  ChannelRequest,
  ChannelResponse,
  channelRouteSchema,
  decodeChannelJson,
} from "./channel-io.ts";
import { reject } from "./http-io.ts";
import { earlySubscriptionFor, requestBodyLimitFor } from "./http.ts";

const encoder = new TextEncoder();
const MAX_CHANNELS = 128;
const noop = () => {};
const REQUEST_BODY_TIMEOUT_MS = 10_000;

interface ChannelAcceptorOptions {
  environmentId: string;
  signal: AbortSignal;
  access: AccessAuthority;
  readKeys(): Promise<{ current: EnvironmentChannelKey; previous?: EnvironmentChannelKey }>;
  dispatch(
    request: ChannelRequest,
    response: ChannelResponse,
    caller: ChannelCaller,
  ): Promise<void>;
  upgradeLimit(path: string): number;
  upgrade?(path: string, stream: Stream, caller: ChannelCaller): Promise<void>;
}

export function createChannelAcceptor(options: ChannelAcceptorOptions): {
  accept(carrier: Carrier, signal: AbortSignal): Promise<void>;
  closeChannels(): void;
} {
  const live = new Set<AbortController>();
  let keys: ReturnType<ChannelAcceptorOptions["readKeys"]> | undefined;

  function readKeys() {
    keys ??= options.readKeys().finally(() => {
      keys = undefined;
    });
    return keys;
  }

  async function accept(carrier: Carrier, signal: AbortSignal): Promise<void> {
    if (live.size >= MAX_CHANNELS) {
      carrier.close(new Error("Secure channel capacity reached."));
      return;
    }
    const channel = new AbortController();
    const lifetime = AbortSignal.any([options.signal, channel.signal]);
    const interrupt = (reason: unknown) => channel.abort(new SecureChannelInterrupted(reason));
    const onDisconnect = () => interrupt(signal.reason);
    if (signal.aborted) onDisconnect();
    else signal.addEventListener("abort", onDisconnect, { once: true });
    const onAbort = () => carrier.close(lifetime.reason);
    const stop = carrier.onClose(interrupt);
    let unwatch = noop;
    let pendingExpiry: ReturnType<typeof setTimeout> | undefined;
    let mobileIdle: ReturnType<typeof setTimeout> | undefined;
    live.add(channel);
    try {
      lifetime.throwIfAborted();
      lifetime.addEventListener("abort", onAbort, { once: true });
      let device: ReturnType<typeof identifyChannelDevice> | undefined;
      let trusted = false;
      let enrollment: number | null | undefined;
      let knownRevoked = false;
      let early: EarlyIntent | undefined;
      let commitment: string | undefined;
      let challenge: string | undefined;
      let authenticated = false;

      function recordActivity() {
        const current = device;
        const admittedEnrollment = enrollment;
        if (!authenticated || !trusted || !current || admittedEnrollment === undefined) return;
        // An unavailable Access worker must not interrupt an authenticated channel for activity metadata.
        void Promise.resolve()
          .then(() => options.access.recordChannelActivity(current.id, admittedEnrollment))
          .catch(() => {});
      }

      function trust(current: { id: string }) {
        lifetime.throwIfAborted();
        unwatch();
        const revoked = new AbortController();
        const onRevoked = () => channel.abort(revoked.signal.reason);
        revoked.signal.addEventListener("abort", onRevoked, { once: true });
        const unsubscribe = options.access.watchAccessSession({ deviceId: current.id }, revoked);
        unwatch = () => {
          revoked.signal.removeEventListener("abort", onRevoked);
          unsubscribe();
        };
        lifetime.throwIfAborted();
        enrollment = options.access.channelDeviceEnrollment(current.id);
        if (enrollment === undefined || options.access.channelDeviceTrust(current.id) !== "trusted")
          throw new DeviceTrustRevoked();
        trusted = true;
        clearTimeout(pendingExpiry);
        recordActivity();
      }

      const session = await acceptResponder(carrier, {
        maxIncomingMessageBytes(stream) {
          const route = channelRouteSchema.safeParse(decodeChannelJson(stream.metadata));
          if (!route.success) return 0;
          if (route.data.method === "UPGRADE")
            return trusted ? options.upgradeLimit(route.data.path) : 0;
          const limit = requestBodyLimitFor(route.data.path);
          return trusted ? limit : Math.min(limit, 4096);
        },
        async selectEnvironmentKey(selector) {
          const { current, previous } = await readKeys();
          const encoded = Buffer.from(selector).toString("base64url");
          const selected = [current, previous].find(
            (candidate) =>
              candidate?.certificate.publicKey === encoded &&
              candidate.certificate.notAfter > Date.now(),
          );
          return selected
            ? { environmentKey: { ...selected, environmentId: options.environmentId } }
            : { certificate: encoder.encode(JSON.stringify(current.certificate)) };
        },
        verifyDevice(publicKey) {
          lifetime.throwIfAborted();
          device = identifyChannelDevice(publicKey);
          const admission = options.access.channelDeviceTrust(device.id);
          if (admission === "trusted") trust(device);
          knownRevoked = admission === "reject";
          // A verified, persistently revoked key receives a Noise-protected denial and no dispatch.
          return knownRevoked ? "untrusted" : admission;
        },
        replyToDevice(_publicKey, admission, intent) {
          if (knownRevoked) return encoder.encode(JSON.stringify({ status: "revoked" }));
          if (admission === "trusted") {
            if (intent && earlySubscriptionFor(intent.operation)) early = intent;
            return encoder.encode(JSON.stringify({ status: "trusted" }));
          }
          if (intent?.operation === CHANNEL_ENROLLMENT_INTENT) {
            const parsed = channelEnrollmentIntentSchema.safeParse(
              decodeChannelJson(intent.payload),
            );
            if (parsed.success) {
              commitment = parsed.data.commitment;
              challenge = randomBytes(32).toString("base64url");
            }
          }
          return encoder.encode(JSON.stringify({ status: "untrusted", challenge }));
        },
      });
      if (!device || !session.peerDevice)
        throw new Error("Secure channel device was not verified.");
      if (knownRevoked) {
        await session.authenticated;
        session.close();
        return;
      }
      const identity = device;
      const publicKey = session.peerDevice.publicKey;
      let enrollmentRunning = false;
      let pendingReceipt: string | undefined;
      let approvalGranted = false;
      if (!trusted) pendingExpiry = setTimeout(() => channel.abort(), APPROVAL_LIFETIME_MS).unref();

      const caller: ChannelCaller = {
        kind: "channel",
        scope: `channel:${randomBytes(32).toString("base64url")}`,
        deviceId: identity.id,
        publicKey: Buffer.from(publicKey).toString("base64url"),
        lifetime,
        active: () =>
          trusted &&
          !lifetime.aborted &&
          options.access.channelDeviceEnrollment(identity.id) === enrollment,
        deviceName: () => options.access.channelDeviceName(identity.id),
        outputReplayScope: () =>
          enrollment === undefined ? undefined : JSON.stringify([identity.id, enrollment]),
        async redeemGrant(input: ChannelGrant, signal: AbortSignal) {
          if (
            !authenticated ||
            !challenge ||
            !commitment ||
            enrollmentRunning ||
            pendingReceipt ||
            trusted
          )
            return "invalid_grant";
          enrollmentRunning = true;
          const proof = { publicKey, challenge, commitment };
          challenge = undefined;
          try {
            const result = await options.access.redeemChannelGrant(input, proof, signal);
            if (typeof result === "string") return result;
            if ("pending" in result) {
              pendingReceipt = result.pending.receipt;
              return { pending: { expiresAt: result.pending.expiresAt } };
            }
            trust(identity);
            return result;
          } finally {
            enrollmentRunning = false;
          }
        },
        async redeemTicket(input: ChannelTicket, signal: AbortSignal) {
          if (!authenticated || enrollmentRunning || pendingReceipt || signal.aborted)
            return "invalid_ticket";
          enrollmentRunning = true;
          try {
            const result = await options.access.redeemChannelTicket(input, publicKey, signal);
            if (result === "trusted" && !trusted) trust(identity);
            return result;
          } finally {
            enrollmentRunning = false;
          }
        },
        async approvalStatus() {
          if (approvalGranted) return { state: "approved" };
          if (!authenticated || !pendingReceipt) return { state: "expired" };
          const result = await options.access.approvalStatus(pendingReceipt);
          if (result.state === "approved" && !trusted) {
            trust(identity);
            approvalGranted = true;
            const consumed = pendingReceipt;
            pendingReceipt = undefined;
            if (consumed) await options.access.clearApprovalReceipt(consumed);
          }
          return result;
        },
        async cancelPendingApproval() {
          if (!authenticated || !pendingReceipt || trusted || lifetime.aborted) return false;
          const canceled = pendingReceipt;
          pendingReceipt = undefined;
          await options.access.clearApprovalReceipt(canceled);
          return true;
        },
        disconnect: () => channel.abort(),
      };

      // OPEN can follow the ACK immediately. Session queues it until this listener is installed.
      void session.authenticated.then(
        () => {
          authenticated = true;
          recordActivity();
        },
        () => {},
      );
      function touchMobile() {
        clearTimeout(mobileIdle);
        mobileIdle = setTimeout(
          () => interrupt(new Error("Mobile Secure channel heartbeat expired.")),
          MOBILE_CHANNEL_IDLE_MS,
        ).unref();
      }
      session.onStream((stream) => {
        void session.authenticated
          .then(() => receive(stream, caller, touchMobile))
          .catch(() => stream.reset());
      });
      if (early && caller.active()) startEarly(session, early, caller);
      await session.closed;
      recordActivity();
    } catch (error) {
      carrier.close(error);
    } finally {
      clearTimeout(pendingExpiry);
      clearTimeout(mobileIdle);
      unwatch();
      lifetime.removeEventListener("abort", onAbort);
      signal.removeEventListener("abort", onDisconnect);
      stop();
      live.delete(channel);
    }
  }

  async function receive(stream: Stream, caller: ChannelCaller, touchMobile: () => void) {
    const route = channelRouteSchema.safeParse(decodeChannelJson(stream.options.metadata));
    if (!route.success) return stream.reset();
    if (route.data.method === "UPGRADE") {
      if (!options.upgrade) return stream.reset();
      return options.upgrade(route.data.path, stream, caller);
    }
    const lifetime = AbortSignal.any([caller.lifetime, stream.signal]);
    const scoped: ChannelCaller = {
      ...caller,
      lifetime,
      active: () => !lifetime.aborted && caller.active(),
    };
    const input = stream.messages[Symbol.asyncIterator]();
    const timer = setTimeout(() => stream.reset(), REQUEST_BODY_TIMEOUT_MS).unref();
    try {
      const body = await input.next();
      const end = await input.next();
      if (body.done || !end.done) return stream.reset();
      clearTimeout(timer);
      if (route.data.path === CHANNEL_PING_PATH && scoped.active()) {
        const heartbeat = decodeChannelJson(body.value);
        if (
          typeof heartbeat === "object" &&
          heartbeat &&
          "mobile" in heartbeat &&
          heartbeat.mobile === true
        )
          touchMobile();
      }
      await serve(stream, route.data.path, body.value, scoped);
    } finally {
      clearTimeout(timer);
    }
  }

  function startEarly(session: Session, intent: EarlyIntent, caller: ChannelCaller) {
    const stream = session.openStream({
      priority: "metadata",
      compressible: true,
      metadata: encoder.encode(JSON.stringify({ path: intent.operation })),
    });
    const lifetime = AbortSignal.any([caller.lifetime, stream.signal]);
    const scoped = { ...caller, lifetime, active: () => !lifetime.aborted && caller.active() };
    void serve(stream, intent.operation, intent.payload, scoped, true).catch(() => stream.reset());
  }

  async function serve(
    stream: Stream,
    path: string,
    body: Uint8Array,
    caller: ChannelCaller,
    early = false,
  ) {
    const response = new ChannelResponse(stream, caller.lifetime, early);
    try {
      if (path === CHANNEL_PING_PATH && caller.active()) {
        response.writeHead(204).end();
      } else
        await options.dispatch(new ChannelRequest(path, body, caller.lifetime), response, caller);
    } catch (error) {
      if (response.headersSent || response.destroyed) throw error;
      if (error instanceof AccessUnavailable) reject(response, 503, "access_unavailable");
      else throw error;
    }
    await response.finished();
  }

  return {
    accept,
    closeChannels() {
      for (const channel of live) channel.abort(new AccessUnavailable());
    },
  };
}
