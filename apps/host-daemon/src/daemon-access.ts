import { Access, ServiceDiscovery } from "@sigo/access/server";
import {
  loadAccountLink,
  loadRelayIdentity,
  readAccountLinkStatus,
} from "@sigo/environment/server";
import { PUSH_REGISTRATION_CASCADE } from "@sigo/notifications/server";
import { Notifications } from "@sigo/notifications/server";

import type { AccessAuthority } from "./access-authority.ts";
import { createAccessSupervisor } from "./access-supervisor.ts";
import { signEnvironmentMessage } from "./bot-runtime.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { approvalRequestNotice, newDeviceNotice } from "./notices.ts";
import type { StreamsSupervisor } from "./streams-supervisor.ts";

export interface DaemonAccessOptions {
  readonly options: HostDaemonOptions;
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly shutdown: AbortSignal;
  readonly log: (message: string) => void;
  closeChannels(): void;
  readonly getStreamsSupervisor: () => Pick<StreamsSupervisor, "dropRemote"> | undefined;
}

/** Device trust/session authority, notifications, and Service discovery for one Host daemon. */
export interface DaemonAccess {
  readonly access: AccessAuthority;
  readonly accessSupervisor: ReturnType<typeof createAccessSupervisor> | undefined;
  readonly localAccess: Access | undefined;
  readonly notifications: Notifications;
  readonly serviceDiscovery: ServiceDiscovery;
  readonly directExpo: boolean;
}

export function createDaemonAccess(deps: DaemonAccessOptions): DaemonAccess {
  const { options, stateDirectory, environmentId, identity, log } = deps;
  const shutdown = { signal: deps.shutdown };
  const serviceDiscovery = new ServiceDiscovery();

  const directExpo = options.pushOrigin !== undefined || options.pushAccessToken !== undefined;
  const notifications = new Notifications(stateDirectory, {
    expoOrigin: options.pushOrigin,
    expoAccessToken: options.pushAccessToken,
    accessPrunesRegistrations: options.workers !== undefined,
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
  const accessSupervisor =
    options.workers &&
    createAccessSupervisor({
      executable: options.workers.executable,
      config: { stateDirectory, environmentId },
      activation: { environmentKey: identity.publicKey, gatewayCredentials: !directExpo },
      signal: shutdown.signal,
      log,
      onEvent(event) {
        switch (event.type) {
          case "new_device":
            log(newDeviceNotice({ id: event.id, label: event.label }));
            break;
          case "approval_request":
            log(approvalRequestNotice(event.request));
            break;
          case "push_changed":
            notifications.sync();
            break;
        }
      },
      onUnavailable() {
        deps.getStreamsSupervisor()?.dropRemote();
        deps.closeChannels();
      },
    });

  const localAccess = accessSupervisor ? undefined : createLocalAccess();
  const resolvedAccess = accessSupervisor?.access ?? localAccess;
  if (!resolvedAccess) throw new Error("Missing Access authority.");
  const access: AccessAuthority = resolvedAccess;
  function createLocalAccess(): Access {
    return new Access(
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
  }
  return {
    access,
    accessSupervisor,
    localAccess,
    notifications,
    serviceDiscovery,
    directExpo,
  };
}
