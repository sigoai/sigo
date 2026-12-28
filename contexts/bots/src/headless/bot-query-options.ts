import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import type { UseQueryOptions } from "@tanstack/react-query";

import {
  BotConversationError,
  getBot,
  listBotInbox,
  listBots,
  readBotPresence,
  readBotSnapshot,
  type BotConversationRead,
  type BotSnapshotPresence,
  type BotSnapshotReaderPort,
} from "../client.ts";
import type { BotInboxResponse, ListBotsResponse } from "../contract.ts";

export interface BotEnvironmentClient {
  readonly environmentKey: string;
  readonly environmentId: string;
  readonly rpc: DaemonRpcClient;
  readonly snapshots: BotSnapshotReaderPort;
  readonly syncSnapshotKey?: (() => Promise<unknown>) | undefined;
}

export interface BotEnvironmentTarget extends BotEnvironmentClient {
  readonly name: string;
  readonly avoidWake: boolean;
}

/** The pause before Bots that could not be read are asked for again. */
const CATALOG_RETRY_MS = 10_000;

export const botQueryKeys: {
  list(key: string): readonly ["environment", string, "bots", "list"];
  inbox(key: string): readonly ["environment", string, "bots", "inbox"];
  detail(key: string, botId: string): readonly ["environment", string, "bots", "detail", string];
  /** Without a Bot, the key of the Local Tasks of every Bot of the computer. */
  localTasks(key: string, botId?: string): readonly string[];
  /** What a Bot itself asks its owner. Without a Bot, the key of every Bot of the computer. */
  cards(key: string, botId?: string): readonly string[];
  deliveryChange(
    key: string,
    attemptId: string,
    path: string,
  ): readonly ["environment", string, "bots", "delivery-change", string, string];
} = {
  list: (environmentKey: string) => queryKeys.environment(environmentKey, "bots", "list"),
  inbox: (environmentKey: string) => queryKeys.environment(environmentKey, "bots", "inbox"),
  detail: (environmentKey: string, botId: string) =>
    queryKeys.environment(environmentKey, "bots", "detail", botId),
  localTasks: (environmentKey: string, botId?: string) =>
    queryKeys.environment(environmentKey, "bots", "local-tasks", ...(botId ? [botId] : [])),
  cards: (environmentKey: string, botId?: string) =>
    queryKeys.environment(environmentKey, "bots", "cards", ...(botId ? [botId] : [])),
  deliveryChange: (environmentKey: string, attemptId: string, path: string) =>
    queryKeys.environment(environmentKey, "bots", "delivery-change", attemptId, path),
};

export interface BotCatalogRead extends ListBotsResponse {
  readonly source: "live" | "snapshot";
  readonly computerName?: string | undefined;
  readonly queuedCount: number;
  readonly quotaExhausted: boolean;
}

/** The computer saved its Bots, but this device has no key that opens them. A connection to the computer brings the key. */
export class BotCatalogLockedError extends Error {
  override readonly name = "BotCatalogLockedError";
}

export function syncBotSnapshotKey(client: BotEnvironmentClient): void {
  void client.syncSnapshotKey?.().catch(() => undefined);
}

export function botCatalogQueryOptions(
  target: BotEnvironmentTarget,
  online: () => boolean,
): UseQueryOptions<BotCatalogRead> {
  return {
    queryKey: [...botQueryKeys.list(target.environmentKey), target.avoidWake ? "snapshot" : "live"],
    staleTime: () => (!target.avoidWake && online() ? Infinity : 10_000),
    retry: false,
    refetchOnWindowFocus: () => !online(),
    refetchOnReconnect: () => !online(),
    // A stream brings back the Bots of a computer that is asked itself; nothing else asks the Service again.
    refetchInterval: ({ state: { status, error } }) =>
      status === "error" && !(error instanceof BotCatalogLockedError) && CATALOG_RETRY_MS,
    async queryFn({ client: queries, signal }) {
      let failure: unknown;
      if (!target.avoidWake) {
        try {
          const catalog = await listBots(target.rpc, signal);
          if (!signal.aborted) syncBotSnapshotKey(target);
          return { ...catalog, source: "live", queuedCount: 0, quotaExhausted: false };
        } catch (error) {
          signal.throwIfAborted();
          failure = error;
        }
      }
      // A computer that goes offline keeps the Bots that this device has seen on it.
      const seen = target.avoidWake
        ? queries.getQueryData<BotCatalogRead>([
            ...botQueryKeys.list(target.environmentKey),
            "live",
          ])
        : undefined;
      if (seen) return readBotCatalogSnapshot(target, seen);
      const presence = await target.snapshots.readPresence();
      const plaintext = ownPlaintext(target, presence);
      // Without a snapshot the computer has no Bots, unless it was asked and did not answer.
      if (!plaintext && failure !== undefined) throw failure;
      if (!plaintext && presence) throw new BotCatalogLockedError("The saved Bots do not open.");
      return snapshotCatalog(target, presence, plaintext?.bots ?? []);
    },
  };
}

/** The catalog to show after the stream of a computer broke: its snapshot, or the `previous` one if that cannot be read. */
export async function readBotCatalogSnapshot(
  target: BotEnvironmentClient,
  previous: ListBotsResponse,
): Promise<BotCatalogRead> {
  const presence = await readBotPresence(target.snapshots);
  const saved = snapshotCatalog(
    target,
    presence,
    ownPlaintext(target, presence)?.bots ?? previous.bots,
  );
  // A computer without a Bot saves nothing, so what it said before is all there is.
  return { ...saved, firstBot: previous.firstBot };
}

function ownPlaintext(target: BotEnvironmentClient, presence: BotSnapshotPresence | null) {
  const plaintext = presence?.plaintext;
  return plaintext?.environmentId === target.environmentId ? plaintext : undefined;
}

function snapshotCatalog(
  target: BotEnvironmentClient,
  presence: BotSnapshotPresence | null,
  bots: ListBotsResponse["bots"],
): BotCatalogRead {
  return {
    environmentId: target.environmentId,
    revision: 0,
    bots,
    source: "snapshot",
    computerName: ownPlaintext(target, presence)?.environmentName,
    queuedCount: presence?.queuedCount ?? 0,
    quotaExhausted: presence?.quotaExhausted ?? false,
  };
}

export function botInboxQueryOptions(
  target: BotEnvironmentTarget,
  online: () => boolean,
): UseQueryOptions<BotInboxResponse> {
  return {
    queryKey: botQueryKeys.inbox(target.environmentKey),
    enabled: !target.avoidWake,
    staleTime: () => (!target.avoidWake && online() ? Infinity : 5_000),
    retry: false,
    refetchOnWindowFocus: () => !online(),
    refetchOnReconnect: () => !online(),
    queryFn: ({ signal }) => listBotInbox(target.rpc, signal),
  };
}

export function botDetailQueryOptions(
  client: BotEnvironmentClient,
  botId: string,
  avoidWake: boolean,
  online: () => boolean,
  /** Show the saved conversation until the computer answers. The caller tells it apart by its `source`. */
  snapshotWhileConnecting = false,
): UseQueryOptions<BotConversationRead> {
  const loadSnapshot = () => readBotSnapshot(client.snapshots, client.environmentId, botId);
  return {
    queryKey: [
      ...botQueryKeys.detail(client.environmentKey, botId),
      avoidWake ? "snapshot" : "live",
    ],
    staleTime: () => (!avoidWake && online() ? Infinity : 30_000),
    retry: false,
    refetchOnWindowFocus: () => !online(),
    refetchOnReconnect: () => !online(),
    async queryFn({ client: queries, queryKey, signal }) {
      if (avoidWake) return loadSnapshot();
      let settled = false;
      const empty = () => queries.getQueryData(queryKey) === undefined;
      const early = snapshotWhileConnecting && empty() ? loadSnapshot() : undefined;
      void early?.then(
        (read) => {
          // The computer or its stream may have answered first; the saved conversation is older.
          if (!settled && !signal.aborted && empty()) queries.setQueryData(queryKey, read);
        },
        () => undefined,
      );
      try {
        const conversation = await getBot(client.rpc, botId, signal);
        settled = true;
        if (!signal.aborted) syncBotSnapshotKey(client);
        return { source: "live", conversation };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof BotConversationError) throw error;
        try {
          return await (early ?? loadSnapshot());
        } catch (snapshotError) {
          signal.throwIfAborted();
          if (
            snapshotError instanceof BotConversationError &&
            snapshotError.kind !== "snapshot_unavailable"
          ) {
            throw snapshotError;
          }
          throw error;
        }
      }
    },
  };
}
