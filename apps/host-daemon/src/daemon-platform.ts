import { createHash } from "node:crypto";

import { environmentKeyFingerprint, type IssuedTicket } from "@sigo/access/contract";
import {
  checkAccountLink,
  environmentName,
  loadAccountLink,
  loadRelayIdentity,
} from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";

import type { AccessAuthority } from "./access-authority.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { unlinkedNotice } from "./notices.ts";

export interface DaemonPlatformOptions {
  readonly options: HostDaemonOptions;
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly access: AccessAuthority;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly shutdown: AbortSignal;
  readonly log: (message: string) => void;
}

/** Service origin resolution, Add-device tickets, and the startup account-link notice. */
export interface DaemonPlatform {
  serviceOrigin(): URL | undefined;
  issueTicket(): Promise<IssuedTicket>;
  checkStartupLink(): Promise<void>;
}

export function createDaemonPlatform(deps: DaemonPlatformOptions): DaemonPlatform {
  const { options, stateDirectory, environmentId, access, identity, log } = deps;
  const shutdown = { signal: deps.shutdown };
  /** Service (API) origin: explicit configuration takes precedence, otherwise the linked Account's Service. */
  function serviceOrigin() {
    if (options.serviceOrigin) return options.serviceOrigin;
    const link = loadAccountLink(stateDirectory);
    return link && readRelayOrigin(link.service);
  }
  /** "Add phone": issues an AddDeviceTicket locally with the environment identity and computer name needed for the QR code (called by Local owner via API). */
  async function issueTicket(): Promise<IssuedTicket> {
    const fingerprint = await environmentKeyFingerprint(identity.publicKey, (bytes) =>
      createHash("sha256").update(bytes).digest(),
    );
    return {
      ...(await access.issueTicket()),
      environmentId,
      fingerprint,
      computer: environmentName().slice(0, 256),
    };
  }

  /** Verify account link on startup; print a local notice once if unlinked. */
  async function checkStartupLink(): Promise<void> {
    await checkAccountLink(stateDirectory, { signal: shutdown.signal })
      .then((state) => {
        if (state.kind === "unlinked")
          log(unlinkedNotice(state.link.service, access.trustedDeviceIds().length));
      })
      .catch((error: unknown) => {
        if (!shutdown.signal.aborted) console.error(error);
      });
  }

  return { serviceOrigin, issueTicket, checkStartupLink };
}
