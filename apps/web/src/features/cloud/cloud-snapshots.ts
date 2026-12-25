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
} from "@sigo/cloud-environments/client";
import {
  botArchivePageAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
} from "@sigo/cloud-environments/contract";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import { canUseWebLease, loadSnapshotKey, saveSnapshotKey } from "../security/access-scopes.ts";
import { leaseLive, resolveCloudClientOptions, snapshotLease } from "./cloud-client.ts";

/** Sync the environment's E2E snapshot key from an online Host daemon into local device storage. */
export async function syncEnvironmentSnapshotKey(
  client: EnvironmentClient,
  service?: URL,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const lease = client.access ?? snapshotLease(service, client.target.environmentId);
  if (!lease || !canUseWebLease(lease)) return undefined;
  const active = signal ? AbortSignal.any([lease.signal, signal]) : lease.signal;
  try {
    const res = await getBotSnapshotKey(client.rpc, active);
    if (active.aborted) return undefined;
    return await saveSnapshotKey(lease, res.keyBase64Url);
  } catch {
    return active.aborted ? undefined : loadSnapshotKey(lease);
  }
}

export interface DecryptedPresenceResult {
  readonly environmentId: string;
  readonly queuedCount: number;
  readonly quotaExhausted: boolean;
  readonly updatedAt: number;
  readonly plaintext: BotPresenceSnapshotPlaintext | null;
}

/**
 * Fetch and decrypt `BotPresenceSnapshot` from Relay with ZERO container wake.
 * Returns `null` if no snapshot exists or the account is not signed in.
 * A missing key or decrypt failure keeps the envelope counts with `plaintext: null`.
 */
export async function fetchDecryptedBotPresence(
  workbench: EnvironmentSession,
  environmentId: string,
  desktopHost?: DesktopHost,
): Promise<DecryptedPresenceResult | null> {
  const lease = snapshotLease(workbench.service, environmentId);
  const options = resolveCloudClientOptions(workbench, desktopHost);
  if (!lease || !options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadSnapshotKey(lease),
    fetchEnvelope: (key) => fetchBotPresenceSnapshot(options, environmentId, key),
    aad: (envelope) => botPresenceSnapshotAad(environmentId, envelope.snapshotSeq),
    schema: botPresenceSnapshotPlaintextSchema,
  });
  if (!opened) return null;
  const { envelope, plaintext } = opened;
  return {
    environmentId,
    queuedCount: envelope.queuedCount,
    quotaExhausted: envelope.quotaExhausted,
    updatedAt: envelope.updatedAt,
    plaintext,
  };
}

/**
 * Fetch and decrypt `EncryptedBotReadSnapshot` from Relay/R2 with ZERO container wake.
 * Used when the owning local computer is offline or the Cloud environment is `Hibernated` / quota-locked.
 */
export async function fetchDecryptedBotReadSnapshot(
  workbench: EnvironmentSession,
  environmentId: string,
  botId: string,
  desktopHost?: DesktopHost,
): Promise<BotReadSnapshotPlaintext | null> {
  const lease = snapshotLease(workbench.service, environmentId);
  const options = resolveCloudClientOptions(workbench, desktopHost);
  if (!lease || !options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadSnapshotKey(lease),
    fetchEnvelope: (key) => fetchBotReadSnapshot(options, environmentId, botId, key),
    aad: (envelope) => botReadSnapshotAad(environmentId, botId, envelope.snapshotSeq),
    schema: { parse: (raw) => ({ raw }) },
  });
  return opened?.plaintext ? parseBotReadSnapshot(opened.plaintext.raw) : null;
}

/** Fetch and decrypt a generational R2 cold-archive page with ZERO container wake. */
export async function fetchDecryptedArchivePage(
  workbench: EnvironmentSession,
  environmentId: string,
  botId: string,
  pageId: string,
  desktopHost?: DesktopHost,
): Promise<BotReadArchivePagePlaintext | null> {
  const lease = snapshotLease(workbench.service, environmentId);
  const options = resolveCloudClientOptions(workbench, desktopHost);
  if (!lease || !options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadSnapshotKey(lease),
    fetchEnvelope: (key) => fetchBotReadArchivePage(options, environmentId, botId, pageId, key),
    aad: () => botArchivePageAad(environmentId, botId, pageId),
    schema: { parse: (raw) => ({ raw }) },
  });
  return opened?.plaintext ? parseBotArchivePage(opened.plaintext.raw) : null;
}
