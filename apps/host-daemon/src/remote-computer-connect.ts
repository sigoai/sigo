import { beginChannelGrant } from "@sigo/access/channel-client";
import { type DeviceKey } from "@sigo/access/contract";
import type { AccountApi } from "@sigo/accounts/client";
import { DESKTOP_WORKBENCH_ORIGIN } from "@sigo/accounts/contract";
import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  ChannelRevoked,
  createCertifiedChannelConnector,
  openRelayCarrier,
  RelayCloseError,
  type CertifiedChannelOptions,
  type ConnectedChannel,
} from "@sigo/relay/channel-client";
import { RELAY_V2_CLOSE, type ChannelKeyCertificate } from "@sigo/relay/contract";
import { WebSocket } from "ws";

import {
  RemoteComputerFailure,
  RemoteComputerPeer,
  type ComputerIdentity,
  type PendingReview,
} from "./remote-computer-peer-session.ts";

interface PeerOptions {
  relay: URL;
  credential: string;
  environmentId: string;
  pin: string;
  certificate?: ChannelKeyCertificate;
  identity: ComputerIdentity;
  signal: AbortSignal;
  shutdown: AbortSignal;
  assertCurrent: () => void;
}

function publicDeviceKey(raw: Buffer): DeviceKey {
  if (raw.length !== 65 || raw[0] !== 4) throw new Error("Invalid Environment public key.");
  return {
    kty: "EC",
    crv: "P-256",
    x: raw.subarray(1, 33).toString("base64url"),
    y: raw.subarray(33).toString("base64url"),
  };
}

async function sha256(bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

function openCarrier(options: PeerOptions, signal: AbortSignal) {
  return openRelayCarrier(
    options.relay,
    options.environmentId,
    options.credential,
    signal,
    (url, protocols) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ws supports the binary frames and event methods used by the Relay adapter.
      new WebSocket(url, protocols, {
        origin: DESKTOP_WORKBENCH_ORIGIN,
      }) as unknown as globalThis.WebSocket,
  );
}

export async function connectRemoteComputer(
  options: PeerOptions,
  account: AccountApi,
  name: string,
): Promise<RemoteComputerPeer> {
  const attempt = new AbortController();
  const signal = AbortSignal.any([attempt.signal, options.shutdown]);
  const cancel = () => attempt.abort(options.signal.reason);
  options.signal.throwIfAborted();
  options.signal.addEventListener("abort", cancel, { once: true });
  const publicKey = Buffer.from(options.identity.publicKey, "base64url");
  const key = publicDeviceKey(publicKey);
  let pending: PendingReview | undefined;
  try {
    options.assertCurrent();
    const certificate = options.certificate;
    if (!certificate) {
      // The Relay can identify a serving legacy registration before the Noise handshake.
      const { carrier, paired } = openCarrier(options, signal);
      try {
        await paired;
      } finally {
        carrier.close();
      }
      throw new RemoteComputerFailure("computer_version_unknown");
    }
    const target: CertifiedChannelOptions = {
      environmentId: options.environmentId,
      identityPin: options.pin,
      certificate,
      carrier: (active) => openCarrier(options, active).carrier,
      device: {
        publicKey,
        sign: async (bytes) =>
          new Uint8Array(
            await crypto.subtle.sign(
              { name: "ECDSA", hash: "SHA-256" },
              options.identity.signingKey,
              bytes,
            ),
          ),
      },
    };
    let connected: ConnectedChannel;
    try {
      connected = await createCertifiedChannelConnector(target)(undefined, signal);
    } catch (error) {
      if (!(error instanceof ChannelPendingTrust)) throw error;
      connected = await createCertifiedChannelConnector({
        ...target,
        enrollment: (active) =>
          beginChannelGrant(
            {
              key,
              pin: options.pin,
              sha256,
              issueGrant: (device, grantSignal) =>
                account.requestBootstrapGrant(options.environmentId, device, grantSignal),
              label: { name, kind: "computer" },
              pending: (review) => {
                pending = review;
              },
            },
            active,
          ),
      })(undefined, signal);
    }
    const peer = new RemoteComputerPeer(connected.session, options.assertCurrent, pending);
    void connected.approval?.then(
      () => peer.approved(),
      // A later command asks the Host for the authoritative status.
      () => undefined,
    );
    return peer;
  } catch (error) {
    attempt.abort();
    if (error instanceof ChannelRevoked) throw new RemoteComputerFailure("device_revoked");
    if (error instanceof ChannelCertificateRejected)
      throw new RemoteComputerFailure("computer_version_unknown");
    if (error instanceof RelayCloseError) {
      if (error.code === RELAY_V2_CLOSE.environment_update_required)
        throw new RemoteComputerFailure("update_daemon");
      if (error.code === RELAY_V2_CLOSE.environment_offline)
        throw new RemoteComputerFailure("computer_offline");
    }
    throw error;
  } finally {
    options.signal.removeEventListener("abort", cancel);
  }
}
