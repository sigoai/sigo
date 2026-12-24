import { createDaemonRpcClient } from "@sigo/daemon-protocol";
import { endDeviceTrust, endTrustOnComputers } from "@sigo/environment/client";
import { ChannelPendingTrust } from "@sigo/relay/channel-client";

import { accountApi, AccountSessionExpired } from "../account/account-api.ts";
import { authorizeMobileEnvironment } from "../security/access-scopes.ts";
import { deleteDevice, deviceScope, loadDevice } from "./device-key.ts";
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

/** `known` is the last computer list on screen, used when the session turns out to have expired. */
export async function endMobileTrust(
  service: URL,
  known: readonly AccountComputer[],
): Promise<EndedTrust> {
  const { origin } = service;
  const listed = await accountApi(service)
    .readEnvironments()
    .then(
      ({ environments }) => environments,
      (error: unknown) => {
        // Without a session no computer can be reached.
        if (error instanceof AccountSessionExpired)
          return known.map(({ id, name }) => ({ id, name, online: false }));
        throw error;
      },
    );
  const keys = await Promise.all(listed.map(({ id }) => loadDevice(deviceScope(origin, id))));
  const computers = listed.filter((_, index) => keys[index]);
  const unreached = await endTrustOnComputers(computers, (id, signal) =>
    endTrustOn(service, id, signal),
  );
  return {
    unreached,
    async deleteKeys() {
      await Promise.all(listed.map(({ id }) => deleteDevice(deviceScope(origin, id))));
      // The next key is a new device: a refusal recorded for the old one does not apply to it.
      await Promise.all(
        computers.map(({ id }) =>
          authorizeMobileEnvironment({ origin, environmentId: id }).catch(() => {
            // The computer stays closed here; Reconnect on its screen opens it.
          }),
        ),
      );
    },
  };
}
