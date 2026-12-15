import { sha256 } from "@noble/hashes/sha2.js";
import { beginChannelGrant } from "@sigo/access/channel-client";
import { AddDeviceRefused } from "@sigo/access/client";
import { DEVICE_ACCESS_PATHS } from "@sigo/access/contract";
import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  ChannelRevoked,
  createCertifiedChannelConnector,
  openRelayCarrier,
  requestChannelSession,
  type ChannelManagerOptions,
} from "@sigo/relay/channel-client";
import type { ChannelManager } from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH } from "@sigo/relay/contract";
import { z } from "zod";

import { accountApi, AccountSessionExpired, GrantRefused } from "../account/account-api.ts";
import { readBearer } from "../account/account-client.ts";
import { readServiceRelay } from "../account/service-relay.ts";
import { clearMobileEnvironment } from "../security/access-scopes.ts";
import { EnvironmentError } from "./connection.ts";
import { daemonProtocol, negotiateMobileDaemonHello } from "./daemon-protocol.ts";
import { loadDevice, loadOrCreateDevice } from "./device-key.ts";
import { mobileDeviceLabel } from "./device-label.ts";
import { AccessRefused } from "./join.ts";
import type { PendingApproval, Target } from "./relay-target.ts";
import { countRelayTraffic } from "./relay-traffic.ts";
const TOKEN_REFRESH_MS = 10 * 60 * 1000;
const ADMISSION_TIMEOUT_MS = 15_000;
const trustedTicket = z.object({ trusted: z.literal(true) });

type NativeWebSocket = new (
  url: string,
  protocols: string[],
  options: { headers: Record<string, string> },
) => WebSocket;

const openSocket = countRelayTraffic((url, protocols) => {
  // React Native's WebSocket accepts request headers in its third argument.
  const Socket = WebSocket as unknown as NativeWebSocket;
  return new Socket(url.href, protocols, { headers: { Origin: MOBILE_APP_ORIGIN } });
});

function revoked(target: Target): never {
  const error = new AccessRefused("device_revoked");
  const access = target.connection.access;
  if (access?.scope.environmentId)
    void clearMobileEnvironment(access, error).catch(() => undefined);
  throw error;
}

export function createMobileConnector(
  targets: ReadonlyMap<string, Target>,
  speculative: ReadonlySet<string>,
  readManager: () => ChannelManager,
): ChannelManagerOptions["connect"] {
  return async (key, early, signal) => {
    const target = targets.get(key);
    if (!target) throw new EnvironmentError(401);
    const { service, environmentId } = target;
    const warmOnly = () => speculative.has(key);
    const scope = `relay:${service.origin}|${environmentId}`;
    const active = AbortSignal.any([signal, target.lifetime]);
    const prepare = AbortSignal.any([active, AbortSignal.timeout(ADMISSION_TIMEOUT_MS)]);
    prepare.throwIfAborted();
    const session = await readBearer(service);
    prepare.throwIfAborted();
    if (!session || (target.session && target.session !== session))
      throw new AccountSessionExpired();
    target.session = session;
    const account = accountApi(service);
    const [relay, entry, token, device] = await Promise.all([
      readServiceRelay(service, prepare),
      target.pin && target.certificate && target.certificate.notAfter > Date.now()
        ? undefined
        : account.readEnvironments(prepare).then(({ environments }) => {
            const found = environments.find(({ id }) => id === environmentId);
            if (!found) throw new AccessRefused("not_in_account");
            return found;
          }),
      target.credential && Date.now() - target.credential.issuedAt < TOKEN_REFRESH_MS
        ? target.credential.token
        : account.readAccountToken(prepare).then((token) => {
            prepare.throwIfAborted();
            target.credential = { token, issuedAt: Date.now() };
            return token;
          }),
      warmOnly() ? loadDevice(scope) : loadOrCreateDevice(scope),
    ]);
    prepare.throwIfAborted();
    if (!device || (entry && warmOnly() && !entry.online)) throw new ChannelPendingTrust();
    if (entry) {
      if (target.pin && target.pin !== entry.publicKey) throw new ChannelCertificateRejected();
      target.pin = entry.publicKey;
      if (entry.channelKeyCertificate) target.certificate = entry.channelKeyCertificate;
      else delete target.certificate;
    }
    const { pin, certificate } = target;
    const carrier = (attemptSignal: AbortSignal) =>
      openRelayCarrier(relay, environmentId, token, attemptSignal, openSocket);
    if (!pin || !certificate || certificate.notAfter <= Date.now()) {
      // Only Relay can distinguish a reachable legacy Host from an offline Computer without a certificate.
      const { carrier: transport, paired } = carrier(prepare);
      try {
        await paired;
        throw new Error("The Environment channel certificate is not available yet.");
      } finally {
        transport.close();
      }
    }

    const ticket = target.ticket;
    let attemptApproval: PendingApproval | undefined;
    const connector = createCertifiedChannelConnector({
      environmentId,
      identityPin: pin,
      certificate,
      device,
      carrier: (attemptSignal) => carrier(attemptSignal).carrier,
      ...(ticket && {
        async redeemTicket(transport, attemptSignal) {
          if (daemonProtocol === "proto") {
            const { redeemProtoChannelTicket } = await import("@sigo/environment/proto-relay");
            await redeemProtoChannelTicket(transport, ticket, attemptSignal);
            return;
          }
          const reply = await requestChannelSession(
            transport,
            DEVICE_ACCESS_PATHS.ticket,
            ticket,
            attemptSignal,
          );
          if (reply.status === 403) throw new AddDeviceRefused("invalid_ticket");
          if (reply.status !== 200) throw new EnvironmentError(reply.status);
          trustedTicket.parse(reply.body);
        },
      }),
      ...(target.enroll &&
        !warmOnly() &&
        !ticket && {
          enrollment: async (attemptSignal) => {
            const grantOptions = {
              key: device.key,
              pin,
              sha256,
              label: mobileDeviceLabel(),
              issueGrant: async (publicKey: typeof device.key, grantSignal: AbortSignal) => {
                try {
                  return await account.requestBootstrapGrant(environmentId, publicKey, grantSignal);
                } catch (error) {
                  if (error instanceof GrantRefused || error instanceof AccountSessionExpired)
                    throw new AccessRefused("not_in_account");
                  throw error;
                }
              },
              pending(
                waiting: PendingApproval["waiting"],
                cancel: (signal: AbortSignal) => Promise<void>,
              ) {
                attemptApproval = {
                  waiting,
                  cancel,
                  status: { state: "pending", expiresAt: waiting.expiresAt },
                };
                target.pending = attemptApproval;
              },
              approvalChanged(status: PendingApproval["status"]) {
                if (attemptApproval) attemptApproval.status = status;
              },
            };
            if (daemonProtocol === "proto") {
              const { beginProtoChannelGrant } = await import("@sigo/environment/proto-relay");
              return beginProtoChannelGrant(grantOptions, attemptSignal);
            }
            return beginChannelGrant(grantOptions, attemptSignal);
          },
        }),
    });

    let connected;
    try {
      delete target.updateRequired;
      connected = await connector(early, active);
      if (daemonProtocol === "proto") {
        await negotiateMobileDaemonHello(connected.session, active);
      }
    } catch (error) {
      if (error instanceof EnvironmentUpdateRequired) {
        target.updateRequired = error;
        connected?.session.close(error);
        throw error;
      }
      if (error instanceof ChannelRevoked) return revoked(target);
      if (error instanceof ChannelPendingTrust) target.trusted = false;
      throw error;
    }
    if (ticket) delete target.ticket;
    if (!connected.approval) {
      target.trusted = true;
      target.enroll = false;
      delete target.pending;
      return daemonProtocol === "proto" ? { ...connected, earlyAccepted: false } : connected;
    }
    const pending = attemptApproval;
    const approval = connected.approval.then(
      () => {
        target.trusted = true;
        target.enroll = false;
      },
      (error: unknown) => {
        if (pending?.status.state === "pending") pending.status = { state: "expired" };
        throw error;
      },
    );
    // A waiting screen can release its subscription without retiring the channel that owns its code.
    void readManager()
      .request(key, CHANNEL_PING_PATH, {}, { signal: active })
      .catch(() => undefined);
    return daemonProtocol === "proto"
      ? { ...connected, earlyAccepted: false, approval }
      : { ...connected, approval };
  };
}
