import {
  ChannelKeyRefresh,
  openInitiator,
  type Carrier,
  type DeviceSigner,
  type EarlyIntent,
  type Session,
} from "@sigo/secure-channel";

import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  ChannelRevoked,
  type ConnectedChannel,
} from "./channel-manager.ts";
import {
  channelAccessReplySchema,
  verifyChannelKeyCertificate,
  type ChannelKeyCertificate,
} from "./contract.ts";

function decodeChannelJson(value: Uint8Array | undefined): unknown {
  if (!value) return undefined;
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(value));
}

const ATTEMPT_MS = 15_000;

export interface ChannelEnrollment {
  /** An enrollment intent can be sent only when the device expects it needs a grant. */
  readonly intent: EarlyIntent;
  /** Runs after Noise authenticates the Host reply. An outstanding approval holds subscriptions. */
  complete(
    session: Session,
    challenge: string,
    signal: AbortSignal,
  ): Promise<{ approval?: Promise<void> }>;
}

export interface CertifiedChannelOptions {
  readonly environmentId: string;
  readonly identityPin: string;
  readonly certificate: ChannelKeyCertificate;
  readonly device: DeviceSigner;
  carrier(signal: AbortSignal): Carrier;
  enrollment?(signal: AbortSignal): Promise<ChannelEnrollment>;
  /** Redeems the scanned Add-device code after verifying the Host reply, including for a Trusted device. */
  readonly redeemAddDeviceCode?: (
    session: Session,
    signal: AbortSignal,
  ) => Promise<{ approval?: Promise<void> }>;
}

/** Each attempt verifies the pinned key before dialing and handles at most one signed replacement. */
export function createCertifiedChannelConnector(
  options: CertifiedChannelOptions,
): (early: EarlyIntent | undefined, signal: AbortSignal) => Promise<ConnectedChannel> {
  let certificate = options.certificate;
  let enrollmentResolved = false;
  const target = { environmentId: options.environmentId, identityPin: options.identityPin };
  return async (early, signal) => {
    const lifetime = new AbortController();
    const active = AbortSignal.any([signal, lifetime.signal]);
    const initial = await verifyChannelKeyCertificate(certificate, target);
    if (!initial) throw new ChannelCertificateRejected();
    const redeemAddDeviceCode = enrollmentResolved ? undefined : options.redeemAddDeviceCode;
    const enrollment =
      enrollmentResolved || redeemAddDeviceCode ? undefined : options.enrollment?.(active);
    // Open the carrier while generating the commitment and requesting a grant.
    let carrier: Carrier | undefined;
    let session: Session | undefined;
    const deadline = setTimeout(
      () => lifetime.abort(new Error("Secure channel connection timed out.")),
      ATTEMPT_MS,
    );
    try {
      carrier = options.carrier(active);
      const pending = await enrollment;
      active.throwIfAborted();
      async function negotiate(currentCarrier: Carrier, publicKey: CryptoKey) {
        const earlyData = redeemAddDeviceCode ? undefined : (pending?.intent ?? early);
        return openInitiator(currentCarrier, {
          environmentKey: { environmentId: target.environmentId, publicKey },
          device: options.device,
          ...(earlyData && { earlyData }),
          requestCertificateRefresh: true,
        });
      }
      try {
        session = await negotiate(carrier, initial.publicKey);
      } catch (error) {
        if (!(error instanceof ChannelKeyRefresh)) throw error;
        let presented: unknown;
        try {
          presented = decodeChannelJson(error.certificate);
        } catch {
          throw new ChannelCertificateRejected();
        }
        const replacement = await verifyChannelKeyCertificate(presented, target);
        if (!replacement || replacement.certificate.publicKey === initial.certificate.publicKey)
          throw new ChannelCertificateRejected();
        active.throwIfAborted();
        carrier = options.carrier(active);
        try {
          session = await negotiate(carrier, replacement.publicKey);
        } catch (retry) {
          if (retry instanceof ChannelKeyRefresh) throw new ChannelCertificateRejected();
          throw retry;
        }
        certificate = replacement.certificate;
      }
      const reply = channelAccessReplySchema.parse(decodeChannelJson(session.reply));
      if (reply.status === "revoked") throw new ChannelRevoked();
      if (redeemAddDeviceCode) {
        enrollmentResolved = true;
        const result = await redeemAddDeviceCode(session, active);
        return { session, earlyAccepted: false, ...result };
      }
      if (reply.status === "trusted") {
        enrollmentResolved = true;
        return { session, ...(pending && { earlyAccepted: false }) };
      }
      if (!pending || !reply.challenge) throw new ChannelPendingTrust();
      enrollmentResolved = true;
      const result = await pending.complete(session, reply.challenge, active);
      return { session, earlyAccepted: false, ...result };
    } catch (error) {
      session?.close();
      carrier?.close();
      lifetime.abort(error);
      throw error;
    } finally {
      clearTimeout(deadline);
    }
  };
}
