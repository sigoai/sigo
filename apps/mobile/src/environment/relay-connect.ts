import { sha256 } from "@noble/hashes/sha2.js";
import { AccountApi } from "@sigo/accounts/client";
import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";
import { createDaemonRpcClient } from "@sigo/daemon-protocol";
import {
  EnvironmentUpdateRequired,
  requestComputerUpdate,
  type ComputerUpdateProgress,
} from "@sigo/environment/client";
import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  ChannelRevoked,
  createCertifiedChannelConnector,
  openRelayCarrier,
  type ChannelManagerOptions,
} from "@sigo/relay/channel-client";
import type { ChannelManager } from "@sigo/relay/channel-client";

import { accountApi, AccountSessionExpired, GrantRefused } from "../account/account-api.ts";
import { readBearer } from "../account/account-client.ts";
import { readServiceRelay } from "../account/service-relay.ts";
import { clearMobileEnvironment } from "../security/access-scopes.ts";
import { EnvironmentError } from "./connection.ts";
import { negotiateMobileDaemonHello } from "./daemon-protocol.ts";
import {
  deviceScope,
  loadDevice,
  loadOrCreateDevice,
  type NativeDeviceSigner,
} from "./device-key.ts";
import { mobileDeviceLabel } from "./device-label.ts";
import { AccessRefused, type WaitingApproval } from "./join.ts";
import type { PendingApproval, Target } from "./relay-target.ts";
import { countRelayTraffic } from "./relay-traffic.ts";
const TOKEN_REFRESH_MS = 10 * 60 * 1000;
const ADMISSION_TIMEOUT_MS = 15_000;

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

export interface PhoneConnectionOptions {
  readonly bearer: string;
  readonly cancelPendingFor?: NativeDeviceSigner;
  readonly pending?: (
    waiting: WaitingApproval,
    cancel: (signal: AbortSignal) => Promise<void>,
  ) => void;
}

export type RelayTarget = Omit<Target, "connection"> & {
  connection?: Target["connection"];
  attempt?: PhoneConnectionOptions;
  /** Opens a computer whose protocol this app does not speak. */
  forUpdate?: true;
};

function revoked(target: RelayTarget): never {
  const error = new AccessRefused("device_revoked");
  const access = target.connection?.access;
  if (access?.scope.environmentId)
    void clearMobileEnvironment(access, error).catch(() => undefined);
  throw error;
}

/** Asks an outdated computer to update itself, on a channel of its own that skips the refused hello. */
export async function* requestMobileComputerUpdate(
  target: Target,
  signal: AbortSignal,
): AsyncGenerator<ComputerUpdateProgress> {
  const { id } = target.connection;
  const once: RelayTarget = { ...target, enroll: false, forUpdate: true };
  const connect = createMobileConnector(new Map([[id, once]]), new Set());
  const { session } = await connect(id, undefined, signal);
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    yield* requestComputerUpdate(rpc, signal);
  } finally {
    rpc.dispose();
    session.close();
  }
}

export function createMobileConnector(
  targets: ReadonlyMap<string, RelayTarget>,
  speculative: ReadonlySet<string>,
  readManager?: () => ChannelManager,
): ChannelManagerOptions["connect"] {
  return async (key, early, signal) => {
    const target = targets.get(key);
    if (!target) throw new EnvironmentError(401);
    const { service, environmentId } = target;
    const warmOnly = () => speculative.has(key);
    const scope = deviceScope(service.origin, environmentId);
    const active = AbortSignal.any([signal, target.lifetime]);
    const prepare = AbortSignal.any([active, AbortSignal.timeout(ADMISSION_TIMEOUT_MS)]);
    prepare.throwIfAborted();
    const session = target.attempt?.bearer ?? (await readBearer(service));
    prepare.throwIfAborted();
    if (!session || (target.session && target.session !== session))
      throw new AccountSessionExpired();
    target.session = session;
    const account = target.attempt
      ? new AccountApi(service, { bearer: async () => session })
      : accountApi(service);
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
      target.attempt?.cancelPendingFor ??
        (warmOnly() ? loadDevice(scope) : loadOrCreateDevice(scope)),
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

    const addDeviceCode = target.addDeviceCode;
    let attemptApproval: PendingApproval | undefined;
    const connector = createCertifiedChannelConnector({
      environmentId,
      identityPin: pin,
      certificate,
      device,
      carrier: (attemptSignal) => carrier(attemptSignal).carrier,
      ...(addDeviceCode && {
        async redeemAddDeviceCode(transport, attemptSignal) {
          const { redeemAddDeviceCode } = await import("@sigo/environment/device-enrollment");
          return redeemAddDeviceCode(transport, addDeviceCode, attemptSignal, {
            key: device.key,
            pin,
            sha256,
            ...(target.attempt?.cancelPendingFor && { cancelPending: true }),
            ...(target.attempt?.pending && {
              pending(waiting, cancel) {
                target.attempt?.pending?.(waiting, async (cancelSignal) => {
                  try {
                    await cancel(cancelSignal);
                  } catch {
                    cancelSignal.throwIfAborted();
                    const recovery: RelayTarget = {
                      service,
                      environmentId,
                      pin,
                      addDeviceCode,
                      attempt: { bearer: session, cancelPendingFor: device },
                      lifetime: cancelSignal,
                      enroll: false,
                      trusted: false,
                    };
                    const reconnect = createMobileConnector(new Map([[key, recovery]]), new Set());
                    const result = await reconnect(key, undefined, cancelSignal);
                    result.session.close();
                  }
                });
              },
            }),
          });
        },
      }),
      ...(target.enroll &&
        !warmOnly() &&
        !addDeviceCode && {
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
            const { beginGrantEnrollment } = await import("@sigo/environment/device-enrollment");
            return beginGrantEnrollment(grantOptions, attemptSignal);
          },
        }),
    });

    let connected;
    try {
      delete target.updateRequired;
      connected = await connector(early, active);
      if (target.forUpdate) return connected;
      if (target.attempt) {
        await connected.approval;
        if (target.attempt.cancelPendingFor) return connected;
        await negotiateMobileDaemonHello(connected.session, active);
        return { session: connected.session, earlyAccepted: false };
      }
      await negotiateMobileDaemonHello(connected.session, active);
    } catch (error) {
      connected?.session.close();
      if (error instanceof EnvironmentUpdateRequired) {
        target.updateRequired = error;
        throw error;
      }
      if (error instanceof ChannelRevoked) return revoked(target);
      if (error instanceof ChannelPendingTrust) target.trusted = false;
      throw error;
    }
    if (addDeviceCode) delete target.addDeviceCode;
    if (!connected.approval) {
      target.trusted = true;
      target.enroll = false;
      delete target.pending;
      return connected;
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
    void readManager?.()
      .ping(key, active)
      .catch(() => undefined);
    return { ...connected, earlyAccepted: false, approval };
  };
}
