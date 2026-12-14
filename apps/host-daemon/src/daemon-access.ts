import { Access, ServiceDiscovery } from "@sigo/access/server";
import {
  loadAccountLink,
  loadRelayIdentity,
  readAccountLinkStatus,
} from "@sigo/environment/server";
import { Notifications, PUSH_REGISTRATION_CASCADE } from "@sigo/notifications/server";

import type { AccessAuthority } from "./access-authority.ts";
import { signEnvironmentMessage } from "./bot-runtime.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { approvalRequestNotice, newDeviceNotice } from "./notices.ts";

export interface DaemonAccessOptions {
  readonly options: HostDaemonOptions;
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly log: (message: string) => void;
}

/** Device trust/session authority, notifications, and Service discovery for one Host daemon. */
export interface DaemonAccess {
  readonly access: AccessAuthority;
  readonly localAccess: Access;
  readonly notifications: Notifications;
  readonly serviceDiscovery: ServiceDiscovery;
  readonly directExpo: boolean;
}

export function createDaemonAccess(deps: DaemonAccessOptions): DaemonAccess {
  const { options, stateDirectory, environmentId, identity, log } = deps;
  const serviceDiscovery = new ServiceDiscovery();

  const directExpo = options.pushOrigin !== undefined || options.pushAccessToken !== undefined;
  const notifications = new Notifications(stateDirectory, {
    expoOrigin: options.pushOrigin,
    expoAccessToken: options.pushAccessToken,
    accessPrunesRegistrations: false,
    gateway: directExpo
      ? undefined
      : {
          environmentId,
          service() {
            const link = loadAccountLink(stateDirectory);
            return link && !link.unlinkedAt ? new URL(link.service) : undefined;
          },
          sign: (message) => signEnvironmentMessage(identity.signingKey, message),
        },
  });
  // Access runs in the resident Host daemon process (ADR-0067, SIGO-769).
  const localAccess = new Access(
    stateDirectory,
    {
      environmentId,
      serviceDiscovery,
      environmentKey: identity.publicKey,
      linkedAccount() {
        const link = loadAccountLink(stateDirectory);
        return link && !link.unlinkedAt
          ? { service: link.service, accountId: link.accountId }
          : undefined;
      },
      readLinkStatus: (link, signal) => readAccountLinkStatus(link, environmentId, signal),
      onNewDevice(device) {
        log(newDeviceNotice(device));
      },
      onApprovalRequest(request) {
        log(approvalRequestNotice(request));
      },
      // Push registrations are deleted upon revocation; trigger the push loop to remove the device token from the gateway immediately.
      onDeviceRevoked: () => notifications.sync(),
    },
    [PUSH_REGISTRATION_CASCADE],
  );
  const access: AccessAuthority = localAccess;
  return {
    access,
    localAccess,
    notifications,
    serviceDiscovery,
    directExpo,
  };
}
