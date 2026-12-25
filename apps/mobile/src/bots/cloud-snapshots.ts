import { getBotSnapshotKey, parseBotArchivePage, parseBotReadSnapshot } from "@sigo/bots/client";
import {
  botPresenceSnapshotPlaintextSchema,
  type BotPresenceSnapshotPlaintext,
  type BotReadArchivePagePlaintext,
  type BotReadSnapshotPlaintext,
} from "@sigo/bots/contract";
import {
  fetchBotPresenceSnapshot,
  fetchBotReadArchivePage,
  fetchBotReadSnapshot,
  openSealedSnapshot,
  type CloudClientOptions,
} from "@sigo/cloud-environments/client";
import {
  botArchivePageAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
} from "@sigo/cloud-environments/contract";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";

import { readBearer } from "../account/account-client.ts";
import {
  loadMobileSnapshotKey,
  mobileAccess,
  saveMobileSnapshotKey,
  type MobileAccessLease,
} from "../security/access-scopes.ts";

export async function syncMobileSnapshotKey(
  lease: MobileAccessLease,
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const active = signal ? AbortSignal.any([lease.signal, signal]) : lease.signal;
  if (active.aborted) return undefined;
  try {
    const res = await getBotSnapshotKey(rpc, active);
    if (active.aborted) return undefined;
    await saveMobileSnapshotKey(lease, res.keyBase64Url);
    return active.aborted ? undefined : res.keyBase64Url;
  } catch {
    return active.aborted ? undefined : loadMobileSnapshotKey(lease).catch(() => undefined);
  }
}

export async function mobileCloudOptions(service: URL): Promise<CloudClientOptions | undefined> {
  const bearerToken = await readBearer(service);
  if (!bearerToken) return undefined;
  return {
    serviceOrigin: service.origin,
    bearerToken,
  };
}

export interface MobileDecryptedPresence {
  readonly queuedCount: number;
  readonly quotaExhausted: boolean;
  readonly plaintext: BotPresenceSnapshotPlaintext | null;
}

/** Access fence for snapshot reads: true while the mobile access lease is still open. */
function leaseLive(lease: MobileAccessLease): () => boolean {
  return () => !lease.signal.aborted;
}

/**
 * Fetch and decrypt `BotPresenceSnapshot` from Relay with ZERO container wakes.
 * A missing key or decrypt failure keeps the envelope counts with `plaintext: null`.
 */
export async function fetchMobileDecryptedPresence(
  service: URL,
  environmentId: string,
): Promise<MobileDecryptedPresence | null> {
  const lease = mobileAccess.lease({ origin: service.origin, environmentId });
  if (lease.signal.aborted) return null;
  const options = await mobileCloudOptions(service);
  if (!options) return null;
  try {
    const opened = await openSealedSnapshot({
      live: leaseLive(lease),
      loadKey: () => loadMobileSnapshotKey(lease),
      fetchEnvelope: (key) => fetchBotPresenceSnapshot(options, environmentId, key),
      aad: (envelope) => botPresenceSnapshotAad(environmentId, envelope.snapshotSeq),
      schema: botPresenceSnapshotPlaintextSchema,
    });
    if (!opened) return null;
    return {
      queuedCount: opened.envelope.queuedCount,
      quotaExhausted: opened.envelope.quotaExhausted,
      plaintext: opened.plaintext,
    };
  } catch {
    // Relay is unreachable or returned an unexpected response.
    return null;
  }
}

/** Fetch and decrypt `EncryptedBotReadSnapshot` from Relay/R2 with ZERO container wakes. */
export async function fetchMobileDecryptedReadSnapshot(
  service: URL,
  environmentId: string,
  botId: string,
): Promise<BotReadSnapshotPlaintext | null> {
  const lease = mobileAccess.lease({ origin: service.origin, environmentId });
  if (lease.signal.aborted) return null;
  const options = await mobileCloudOptions(service);
  if (!options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadMobileSnapshotKey(lease),
    fetchEnvelope: (key) => fetchBotReadSnapshot(options, environmentId, botId, key),
    aad: (envelope) => botReadSnapshotAad(environmentId, botId, envelope.snapshotSeq),
    schema: { parse: (raw) => ({ raw }) },
  });
  return opened?.plaintext ? parseBotReadSnapshot(opened.plaintext.raw) : null;
}

/** Fetch and decrypt a generational R2 cold-archive page with ZERO container wakes. */
export async function fetchMobileDecryptedArchivePage(
  service: URL,
  environmentId: string,
  botId: string,
  pageId: string,
): Promise<BotReadArchivePagePlaintext | null> {
  const lease = mobileAccess.lease({ origin: service.origin, environmentId });
  if (lease.signal.aborted) return null;
  const options = await mobileCloudOptions(service);
  if (!options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadMobileSnapshotKey(lease),
    fetchEnvelope: (key) => fetchBotReadArchivePage(options, environmentId, botId, pageId, key),
    aad: () => botArchivePageAad(environmentId, botId, pageId),
    schema: { parse: (raw) => ({ raw }) },
  });
  return opened?.plaintext ? parseBotArchivePage(opened.plaintext.raw) : null;
}
