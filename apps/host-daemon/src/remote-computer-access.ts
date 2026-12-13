import type { DeviceProof } from "@sigo/access/contract";
import { loadAccountLink, readAccountLinkStatus } from "@sigo/environment/server";

import type { RemoteComputerLink } from "./remote-computer-contract.ts";

export interface RemoteLinkOptions {
  stateDirectory: string;
  environmentId: string;
  environmentKey: string;
}

export function encodeComputerKey(key: DeviceProof["key"]): string {
  return Buffer.concat([
    Buffer.of(4),
    Buffer.from(key.x, "base64url"),
    Buffer.from(key.y, "base64url"),
  ]).toString("base64url");
}

/** Revalidate both enrolled Computer identities on the current Account link. */
export async function checkRemoteComputerLink(
  options: RemoteLinkOptions,
  { source, generation }: RemoteComputerLink,
  sourceKey: string,
  signal: AbortSignal,
): Promise<(() => boolean) | undefined> {
  const { stateDirectory, environmentId, environmentKey } = options;
  const link = loadAccountLink(stateDirectory);
  if (!link || link.unlinkedAt || source.id === environmentId) return;
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
  const [destination, caller] = await Promise.all([
    readAccountLinkStatus(link, environmentId, bounded, environmentKey),
    readAccountLinkStatus(link, source.id, bounded, sourceKey),
  ]);
  const currentLink = () => {
    const current = loadAccountLink(stateDirectory);
    return Boolean(
      current &&
      !current.unlinkedAt &&
      current.service === link.service &&
      current.accountId === link.accountId &&
      current.linkedAt.getTime() === link.linkedAt.getTime(),
    );
  };
  if (
    destination?.active &&
    destination.keyMatches &&
    destination.generation === generation &&
    caller?.active &&
    caller.keyMatches &&
    caller.generation === source.generation &&
    currentLink()
  )
    return currentLink;
}
