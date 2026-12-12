import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import {
  deleteBot,
  exportBotMigration,
  getBotSnapshotKey,
  importBotMigration,
  parseBotArchivePage,
  parseBotReadSnapshot,
  type BotApiTransport,
} from "@sigo/bots/client";
import {
  botPresenceSnapshotPlaintextSchema,
  type BotPresenceSnapshotPlaintext,
  type BotReadArchivePagePlaintext,
  type BotReadSnapshotPlaintext,
  type BotSummary,
} from "@sigo/bots/contract";
import { botQueryKeys } from "@sigo/bots/headless";
import {
  deleteEncryptedMigrationBundle,
  fetchBotMigrationSnapshot,
  fetchBotPresenceSnapshot,
  fetchBotReadArchivePage,
  fetchBotReadSnapshot,
  fetchEncryptedMigrationBundle,
  openSealedSnapshot,
  repointWebhookRouteClient,
  stageEncryptedMigrationBundle,
  type CloudClientOptions,
} from "@sigo/cloud-environments/client";
import {
  botArchivePageAad,
  botMigrationBundleAad,
  botMigrationSnapshotAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
  encryptE2eJson,
  generateSnapshotKey,
  sha256Hex,
} from "@sigo/cloud-environments/contract";
import {
  cloudUsageQueryKey,
  cloudUsageQueryOptions,
  useProvisionCloudEnvironment as useSharedProvisionCloudEnvironment,
} from "@sigo/cloud-environments/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { readAccountBearerToken } from "../account/account-api.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import {
  canUseWebLease,
  getWebAccessLease,
  loadSnapshotKey,
  saveSnapshotKey,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import { useWorkbench, type Workbench } from "../workbench/workbench-context.ts";

const desktopCloudResponseSchema = z.object({
  status: z.number().int(),
  body: z.string(),
});

function snapshotLease(service: URL | undefined, environmentId: string) {
  return service && getWebAccessLease({ origin: service.origin, environmentId });
}

/** Access fence for snapshot reads: true while the Web access lease is still usable. */
function leaseLive(lease: WebAccessLease): () => boolean {
  return () => canUseWebLease(lease);
}

/** Build `CloudClientOptions` for either browser (Bearer token) or Desktop (main-process IPC proxy via router context bridge). */
export function resolveCloudClientOptions(
  workbench: Workbench,
  bridge?: DesktopWorkbench,
): CloudClientOptions | undefined {
  const { host, service } = workbench;
  if (!service) return undefined;
  if (host) {
    const cloudBridge = bridge?.cloud;
    if (!cloudBridge) return undefined;
    const desktopFetch: typeof globalThis.fetch = async (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, service);
      const rawMethod = (init?.method ?? "GET").toUpperCase();
      const method =
        rawMethod === "POST" || rawMethod === "PUT" || rawMethod === "DELETE" ? rawMethod : "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      const reply = await cloudBridge.request({
        method,
        path: `${url.pathname}${url.search}`,
        ...(body !== undefined && { body }),
      });
      if (!reply) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      const parsed = desktopCloudResponseSchema.parse(reply);
      return new Response(parsed.body, {
        status: parsed.status,
        headers: { "Content-Type": "application/json" },
      });
    };
    return {
      serviceOrigin: service.origin,
      bearerToken: "desktop-ipc-proxied",
      fetch: desktopFetch,
    };
  }
  const bearerToken = readAccountBearerToken(service);
  if (!bearerToken) return undefined;
  return {
    serviceOrigin: service.origin,
    bearerToken,
  };
}

/**
 * Signed-in account's Cloud plan, monthly runtime hours, 80%/100% flags, and Cloud environments list.
 * Returns `signedIn: false` and `data: undefined` for local-only users so no unsolicited upgrade prompts appear.
 */
export function useCloudUsage() {
  const workbench = useWorkbench();
  const desktopBridge = useDesktopBridge();
  const desktopAccount = useDesktopAccount();
  const browserService = workbench.host ? undefined : workbench.service;
  const browserSession = useBrowserAccountSession(browserService);
  const signedIn = workbench.host
    ? desktopAccount.data?.kind === "signed_in"
    : Boolean(browserService && browserSession.data);
  const options = signedIn ? resolveCloudClientOptions(workbench, desktopBridge) : undefined;

  const query = useQuery(
    cloudUsageQueryOptions(workbench.service?.origin ?? "", options ? () => options : undefined),
  );

  return {
    signedIn,
    data: query.data ?? undefined,
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  };
}

/** Provision a Cloud environment under the signed-in account (auto-called on first Cloud Bot creation). */
export function useProvisionCloudEnvironment() {
  const workbench = useWorkbench();
  const desktopBridge = useDesktopBridge();
  const origin = workbench.service?.origin ?? "";
  return useSharedProvisionCloudEnvironment(
    origin,
    () => resolveCloudClientOptions(workbench, desktopBridge),
    () => crypto.randomUUID(),
    useRefreshAccountEnvironments(origin),
  );
}

function createBotTransport(client: EnvironmentClient): BotApiTransport {
  return {
    async postJson(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      return lease.api
        .post(path, {
          json: { ...proof, ...body },
          ...(signal && { signal }),
        })
        .json();
    },
    async openStream(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      return lease.api.post(path, {
        json: { ...proof, ...body },
        ...(signal && { signal }),
        timeout: false,
      });
    },
  };
}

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
    const res = await getBotSnapshotKey(createBotTransport(client), active);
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
  workbench: Workbench,
  environmentId: string,
  bridge?: DesktopWorkbench,
): Promise<DecryptedPresenceResult | null> {
  const lease = snapshotLease(workbench.service, environmentId);
  const options = resolveCloudClientOptions(workbench, bridge);
  if (!lease || !options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadSnapshotKey(lease),
    fetchEnvelope: () => fetchBotPresenceSnapshot(options, environmentId),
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
  workbench: Workbench,
  environmentId: string,
  botId: string,
  bridge?: DesktopWorkbench,
): Promise<BotReadSnapshotPlaintext | null> {
  const lease = snapshotLease(workbench.service, environmentId);
  const options = resolveCloudClientOptions(workbench, bridge);
  if (!lease || !options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadSnapshotKey(lease),
    fetchEnvelope: () => fetchBotReadSnapshot(options, environmentId, botId),
    aad: (envelope) => botReadSnapshotAad(environmentId, botId, envelope.snapshotSeq),
    schema: { parse: (raw) => ({ raw }) },
  });
  return opened?.plaintext ? parseBotReadSnapshot(opened.plaintext.raw) : null;
}

/**
 * Fetch and decrypt a generational R2 cold-archive page with ZERO container wake.
 */
export async function fetchDecryptedArchivePage(
  workbench: Workbench,
  environmentId: string,
  botId: string,
  pageId: string,
  bridge?: DesktopWorkbench,
): Promise<BotReadArchivePagePlaintext | null> {
  const lease = snapshotLease(workbench.service, environmentId);
  const options = resolveCloudClientOptions(workbench, bridge);
  if (!lease || !options) return null;
  const opened = await openSealedSnapshot({
    live: leaseLive(lease),
    loadKey: () => loadSnapshotKey(lease),
    fetchEnvelope: () => fetchBotReadArchivePage(options, environmentId, botId, pageId),
    aad: () => botArchivePageAad(environmentId, botId, pageId),
    schema: { parse: (raw) => ({ raw }) },
  });
  return opened?.plaintext ? parseBotArchivePage(opened.plaintext.raw) : null;
}

export type BotMigrationResult =
  | {
      readonly status: "requires_confirmation";
      readonly activeTasks: readonly {
        readonly id: string;
        readonly number: number;
        readonly title: string;
      }[];
      readonly pendingAcceptanceCount: number;
    }
  | {
      readonly status: "migrated";
      readonly bot: BotSummary;
      readonly targetEnvironmentId: string;
      readonly repointedWebhookCount: number;
    };

/**
 * End-to-end encrypted Local <-> Cloud Bot migration:
 * 1. Export E2E-encrypted `BotMigrationBundle` (`SOUL.md`, `MEMORY.md`, `Skill`s, config, `Routine`s, conversation history, `BotTask`s, `Proof`s)
 *    from source Host daemon (waiting for active tasks by default or interrupting on explicit confirmation).
 * 2. Stage ONLY ciphertext + `contentHash` in Relay R2 (`apps/relay` never sees plaintext or the ephemeral AES key).
 * 3. Fetch staged ciphertext and import into the destination Host daemon (verifying hash, decrypting with `keyBase64Url`, and recording the migration activity receipt).
 * 4. Atomically repoint all `Webhook` routes in Relay to the destination environment without changing external URLs.
 * 5. Delete the source Bot and purge the staged R2 ciphertext blob.
 */
export async function executeBotMigration(input: {
  readonly workbench: Workbench;
  readonly desktopBridge?: DesktopWorkbench | undefined;
  readonly sourceEnvironmentId: string;
  readonly targetEnvironmentId: string;
  readonly targetRuntime: "local" | "cloud";
  readonly botId: string;
  readonly interruptActiveTasks?: boolean | undefined;
}): Promise<BotMigrationResult> {
  const sourceClient = computerClient(input.workbench, input.sourceEnvironmentId);
  const targetClient = computerClient(input.workbench, input.targetEnvironmentId);
  const sourceTransport = createBotTransport(sourceClient);
  const targetTransport = createBotTransport(targetClient);
  const cloudOptions = resolveCloudClientOptions(input.workbench, input.desktopBridge);

  let migrationId: string;
  let sourceEnvironmentId = input.sourceEnvironmentId;
  let exportedCiphertext: string;
  let exportedContentHash: string;
  let exportedKeyBase64Url: string;
  let sourceWasOffline = false;

  try {
    const exported = await exportBotMigration(sourceTransport, {
      botId: input.botId,
      targetEnvironmentId: input.targetEnvironmentId,
      targetRuntime: input.targetRuntime,
      activeTaskMode: input.interruptActiveTasks ? "interrupt" : "wait",
    });
    if (exported.status === "active_tasks_running") {
      return {
        status: "requires_confirmation",
        activeTasks: exported.activeTasks.map((task) => ({
          id: task.id,
          number: task.number,
          title: task.title,
        })),
        pendingAcceptanceCount: exported.pendingAcceptanceCount,
      };
    }
    migrationId = exported.migrationId;
    sourceEnvironmentId = exported.sourceEnvironmentId;
    exportedCiphertext = exported.ciphertext;
    exportedContentHash = exported.contentHash;
    exportedKeyBase64Url = exported.keyBase64Url;
  } catch (liveExportError) {
    // Offline, hibernated, or 100% quota-exhausted fallback: fetch the zero-wake E2E-encrypted
    // Bot migration snapshot from Relay/R2, decrypt client-side with the environment snapshot key,
    // and re-encrypt under a fresh ephemeral migration key bound to the destination environment.
    if (!cloudOptions) throw liveExportError;
    const access = snapshotLease(input.workbench.service, input.sourceEnvironmentId);
    if (!access) throw liveExportError;
    const offlineSnap = await openSealedSnapshot({
      live: () => !access.signal.aborted,
      loadKey: () => loadSnapshotKey(access),
      fetchEnvelope: () =>
        fetchBotMigrationSnapshot(cloudOptions, input.sourceEnvironmentId, input.botId),
      aad: (envelope) =>
        botMigrationSnapshotAad(input.sourceEnvironmentId, input.botId, envelope.snapshotSeq),
      schema: { parse: (value: unknown) => value },
    });
    access.signal.throwIfAborted();
    if (!offlineSnap || offlineSnap.plaintext === null) throw liveExportError;
    const decryptedBundle = offlineSnap.plaintext;
    migrationId = crypto.randomUUID();
    exportedKeyBase64Url = generateSnapshotKey().keyBase64Url;
    exportedCiphertext = await encryptE2eJson({
      keyBase64Url: exportedKeyBase64Url,
      aad: botMigrationBundleAad(
        migrationId,
        input.sourceEnvironmentId,
        input.targetEnvironmentId,
        input.botId,
      ),
      payload: decryptedBundle,
    });
    exportedContentHash = await sha256Hex(exportedCiphertext);
    sourceWasOffline = true;
  }

  let stagedCiphertext = exportedCiphertext;
  let stagedContentHash = exportedContentHash;

  if (cloudOptions) {
    await stageEncryptedMigrationBundle(cloudOptions, migrationId, {
      ciphertext: exportedCiphertext,
      contentHash: exportedContentHash,
    });
    const staged = await fetchEncryptedMigrationBundle(cloudOptions, migrationId);
    if (!staged) {
      throw new Error("Staged encrypted migration bundle was not found.");
    }
    stagedCiphertext = staged.ciphertext;
    stagedContentHash = staged.contentHash;
  }

  const imported = await importBotMigration(targetTransport, {
    migrationId,
    botId: input.botId,
    sourceEnvironmentId,
    targetRuntime: input.targetRuntime,
    ciphertext: stagedCiphertext,
    contentHash: stagedContentHash,
    keyBase64Url: exportedKeyBase64Url,
  });

  let repointedWebhookCount = 0;
  if (cloudOptions && imported.webhookRoutesToRepoint.length > 0) {
    for (const target of imported.webhookRoutesToRepoint) {
      await repointWebhookRouteClient(cloudOptions, target.routeId, {
        targetEnvironmentId: target.targetEnvironmentId,
        targetIngressPublicKey: target.targetIngressPublicKey,
      });
      repointedWebhookCount += 1;
    }
  }

  if (sourceWasOffline) {
    // Source environment is offline/hibernated/quota-locked; clean up best-effort without blocking migration.
    await deleteBot(sourceTransport, input.botId).catch(() => undefined);
  } else {
    await deleteBot(sourceTransport, input.botId);
  }

  if (cloudOptions) {
    await deleteEncryptedMigrationBundle(cloudOptions, migrationId).catch(() => {});
  }

  return {
    status: "migrated",
    bot: imported.bot,
    targetEnvironmentId: input.targetEnvironmentId,
    repointedWebhookCount,
  };
}

/** React Query hook exposing `executeBotMigration` with automatic cache invalidation for source and target environments. */
export function useMigrateBotMutation() {
  const workbench = useWorkbench();
  const desktopBridge = useDesktopBridge();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      readonly sourceEnvironmentId: string;
      readonly targetEnvironmentId: string;
      readonly targetRuntime: "local" | "cloud";
      readonly botId: string;
      readonly interruptActiveTasks?: boolean | undefined;
    }) => executeBotMigration({ workbench, desktopBridge, ...input }),
    onSuccess(result, vars) {
      if (result.status !== "migrated") return;
      const sourceClient = computerClient(workbench, vars.sourceEnvironmentId);
      const targetClient = computerClient(workbench, vars.targetEnvironmentId);
      void queryClient.invalidateQueries({
        queryKey: botQueryKeys.list(environmentKey(sourceClient.target)),
      });
      void queryClient.invalidateQueries({
        queryKey: botQueryKeys.list(environmentKey(targetClient.target)),
      });
      void queryClient.invalidateQueries({
        queryKey: botQueryKeys.detail(environmentKey(targetClient.target), result.bot.id),
      });
      void queryClient.invalidateQueries({
        queryKey: cloudUsageQueryKey(workbench.service?.origin ?? ""),
      });
    },
  });
}
