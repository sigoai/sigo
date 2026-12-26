import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import { deleteBot, exportBotMigration, importBotMigration } from "@sigo/bots/client";
import { type BotSummary } from "@sigo/bots/contract";
import { botQueryKeys } from "@sigo/bots/headless";
import {
  deleteEncryptedMigrationBundle,
  fetchBotMigrationSnapshot,
  fetchEncryptedMigrationBundle,
  openSealedSnapshot,
  repointWebhookRouteClient,
  stageEncryptedMigrationBundle,
} from "@sigo/cloud-environments/client";
import {
  botMigrationBundleAad,
  botMigrationSnapshotAad,
  encryptE2eJson,
  generateSnapshotKey,
  sha256Hex,
} from "@sigo/cloud-environments/contract";
import {
  cloudUsageQueryKey,
  cloudUsageQueryOptions,
  useProvisionCloudEnvironment as useSharedProvisionCloudEnvironment,
} from "@sigo/cloud-environments/headless";
import { DaemonRpcError } from "@sigo/daemon-protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost, useDesktopHostSnapshot } from "../desktop-host/use-desktop-host.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import {
  useEnvironmentContext,
  type EnvironmentSession,
} from "../environment/environment-context.ts";
import { loadSnapshotKey } from "../security/access-scopes.ts";
import { resolveCloudClientOptions, snapshotLease } from "./cloud-client.ts";

export { resolveCloudClientOptions } from "./cloud-client.ts";
export {
  fetchDecryptedArchivePage,
  fetchDecryptedBotPresence,
  fetchDecryptedBotReadSnapshot,
  syncEnvironmentSnapshotKey,
  type DecryptedPresenceResult,
} from "./cloud-snapshots.ts";

/**
 * Signed-in account's Cloud plan, monthly runtime hours, 80%/100% flags, and Cloud environments list.
 * Returns `signedIn: false` and `data: undefined` for local-only users so no unsolicited upgrade prompts appear.
 */
export function useCloudUsage() {
  const scope = useAccountScope();
  const desktopHost = useDesktopHost();
  const desktopSnapshot = useDesktopHostSnapshot(desktopHost);
  const browserService = desktopHost ? undefined : scope.service;
  const browserSession = useBrowserAccountSession(browserService);
  const signedIn = desktopHost
    ? desktopSnapshot?.status === "authenticated"
    : Boolean(browserService && browserSession.data);
  const options = signedIn ? resolveCloudClientOptions(scope, desktopHost) : undefined;

  const query = useQuery(
    cloudUsageQueryOptions(scope.service?.origin ?? "", options ? () => options : undefined),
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
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const origin = workbench.service?.origin ?? "";
  return useSharedProvisionCloudEnvironment(
    origin,
    () => resolveCloudClientOptions(workbench, desktopHost),
    () => crypto.randomUUID(),
    useRefreshAccountEnvironments(origin),
  );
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
  readonly workbench: EnvironmentSession;
  readonly desktopHost?: DesktopHost | undefined;
  readonly sourceEnvironmentId: string;
  readonly targetEnvironmentId: string;
  readonly targetRuntime: "local" | "cloud";
  readonly botId: string;
  readonly interruptActiveTasks?: boolean | undefined;
}): Promise<BotMigrationResult> {
  const sourceClient = computerClient(input.workbench, input.sourceEnvironmentId);
  const targetClient = computerClient(input.workbench, input.targetEnvironmentId);
  const cloudOptions = resolveCloudClientOptions(input.workbench, input.desktopHost);

  let migrationId: string;
  let sourceEnvironmentId = input.sourceEnvironmentId;
  let exportedCiphertext: string;
  let exportedContentHash: string;
  let exportedKeyBase64Url: string;
  let sourceWasOffline = false;

  try {
    const exported = await exportBotMigration(sourceClient.rpc, {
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
      fetchEnvelope: (key) =>
        fetchBotMigrationSnapshot(cloudOptions, input.sourceEnvironmentId, input.botId, key),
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

  const imported = await importBotMigration(targetClient.rpc, {
    migrationId,
    botId: input.botId,
    sourceEnvironmentId,
    targetRuntime: input.targetRuntime,
    ciphertext: stagedCiphertext,
    contentHash: stagedContentHash,
    keyBase64Url: exportedKeyBase64Url,
  }).catch((error: unknown) => {
    // The bundle was made by a current computer, so a refusal means that the destination is older.
    // It changed nothing, and the Bot is still where it was.
    if (error instanceof DaemonRpcError && error.domainCode === "invalid_bundle") {
      throw new Error("Update Sigo on the destination computer, then move this Bot again.", {
        cause: error,
      });
    }
    throw error;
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
    await deleteBot(sourceClient.rpc, input.botId).catch(() => undefined);
  } else {
    await deleteBot(sourceClient.rpc, input.botId);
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
  const workbench = useEnvironmentContext();
  const desktopHost = useDesktopHost();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      readonly sourceEnvironmentId: string;
      readonly targetEnvironmentId: string;
      readonly targetRuntime: "local" | "cloud";
      readonly botId: string;
      readonly interruptActiveTasks?: boolean | undefined;
    }) => executeBotMigration({ workbench, desktopHost, ...input }),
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
