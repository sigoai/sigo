import { createDaemonRpcClient } from "@sigo/daemon-protocol";
import { endDeviceTrust, endTrustOnComputers } from "@sigo/environment/client";
import { ChannelPendingTrust } from "@sigo/relay/channel-client";

import { accountApi, AccountSessionExpired } from "../account/account-api.ts";
import { authorizeMobileEnvironment } from "../security/access-scopes.ts";
import { deleteDevice, deviceKeyEnvironments, deviceScope, loadDevice } from "./device-key.ts";
import { AccessRefused } from "./join.ts";
import { createMobileConnector } from "./relay-connect.ts";
import { channelKey } from "./relay-target.ts";

// Explicit sign-out ends this phone's trust (ADR-0098). An expired session never comes here and
// keeps the device keys, so signing in again needs no new approval.

interface AccountComputer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

export interface EndedTrust {
  /** Computers that could not be told and may still list this phone. */
  readonly unreached: readonly string[];
  /**
   * Deletes the device keys. Call it once the Service scope is closed: before that, a screen that
   * reconnects without a key would create one and enroll this phone again.
   */
  deleteKeys(): Promise<void>;
}

/**
 * Deletes this phone's device keys of a Service, `known` ones even when the record does not name them. `kept` belong to
 * accounts that stay signed in.
 */
export async function forgetDevices(
  origin: string,
  known: readonly string[],
  kept: readonly string[],
): Promise<void> {
  const held = [...new Set([...known, ...(await deviceKeyEnvironments(origin))])].filter(
    (id) => !kept.includes(id),
  );
  await Promise.all(held.map((id) => deleteDevice(deviceScope(origin, id))));
  // The next key is a new device: a refusal recorded for the old one does not apply to it.
  await Promise.all(
    held.map((environmentId) =>
      authorizeMobileEnvironment({ origin, environmentId }).catch(() => {
        // The computer stays closed here; Reconnect on its screen opens it.
      }),
    ),
  );
}

/** Revokes this phone on one computer over its own channel, which never enrolls. */
async function endTrustOn(service: URL, environmentId: string, signal: AbortSignal): Promise<void> {
  const id = channelKey(service, environmentId);
  const target = { service, environmentId, lifetime: signal, enroll: false, trusted: false };
  // A speculative target only loads an existing key.
  const connect = createMobileConnector(new Map([[id, target]]), new Set([id]));
  try {
    const { session } = await connect(id, undefined, signal);
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      await endDeviceTrust(rpc, signal);
    } finally {
      rpc.dispose();
      session.close();
    }
  } catch (error) {
    // Never approved, already revoked, or no longer on the account: there is no trust to end.
    if (error instanceof ChannelPendingTrust || error instanceof AccessRefused) return;
    throw error;
  }
}

/**
 * `known` is the last computer list on screen: it names computers when the session has expired. `kept` are the computers
 * of accounts that stay signed in.
 */
export async function endMobileTrust(
  service: URL,
  known: readonly AccountComputer[],
  kept: readonly string[],
): Promise<EndedTrust> {
  const { origin } = service;
  // Without a session no computer can be reached.
  const listed = await accountApi(service)
    .readEnvironments()
    .then(
      ({ environments }) => environments,
      (error: unknown) => {
        if (error instanceof AccountSessionExpired) return undefined;
        throw error;
      },
    );
  const named: readonly AccountComputer[] = listed ?? known;
  // The phone's own record decides which keys go: a computer may have left the account. Loading the
  // named ones adds keys that are older than the record.
  const loaded = await Promise.all(named.map(({ id }) => loadDevice(deviceScope(origin, id))));
  const computers = named.filter((_, index) => loaded[index]);
  const held = (await deviceKeyEnvironments(origin)).filter((id) => !kept.includes(id));
  return {
    unreached: listed
      ? await endTrustOnComputers(computers, (id, signal) => endTrustOn(service, id, signal))
      : held.length > computers.length
        ? ["your computers"]
        : computers.map(({ name }) => name),
    deleteKeys: () => forgetDevices(origin, held, kept),
  };
}
