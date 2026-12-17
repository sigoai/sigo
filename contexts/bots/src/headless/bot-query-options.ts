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

export const botQueryKeys: {
  list(key: string): readonly ["environment", string, "bots", "list"];
  inbox(key: string): readonly ["environment", string, "bots", "inbox"];
  detail(key: string, botId: string): readonly ["environment", string, "bots", "detail", string];
} = {
  list: (environmentKey: string) => queryKeys.environment(environmentKey, "bots", "list"),
  inbox: (environmentKey: string) => queryKeys.environment(environmentKey, "bots", "inbox"),
  detail: (environmentKey: string, botId: string) =>
    queryKeys.environment(environmentKey, "bots", "detail", botId),
};

export interface BotCatalogRead extends ListBotsResponse {
  readonly source: "live" | "snapshot";
  readonly computerName?: string | undefined;
  readonly queuedCount: number;
  readonly quotaExhausted: boolean;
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
    async queryFn({ signal }) {
      if (!target.avoidWake) {
        try {
          const catalog = await listBots(target.rpc, signal);
          if (!signal.aborted) syncBotSnapshotKey(target);
          return { ...catalog, source: "live", queuedCount: 0, quotaExhausted: false };
        } catch {
          signal.throwIfAborted();
        }
      }
      return readBotCatalogSnapshot(target);
    },
  };
}

export async function readBotCatalogSnapshot(
  target: BotEnvironmentClient,
  previous?: ListBotsResponse,
): Promise<BotCatalogRead> {
  const presence = await readBotPresence(target.snapshots);
  const plaintext =
    presence?.plaintext?.environmentId === target.environmentId ? presence.plaintext : null;
  return {
    environmentId: target.environmentId,
    revision: 0,
    bots: plaintext?.bots ?? previous?.bots ?? [],
    source: "snapshot",
    computerName: plaintext?.environmentName,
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
    async queryFn({ signal }) {
      if (avoidWake) return loadSnapshot();
      try {
        const conversation = await getBot(client.rpc, botId, signal);
        if (!signal.aborted) syncBotSnapshotKey(client);
        return { source: "live", conversation };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof BotConversationError) throw error;
        try {
          return await loadSnapshot();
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
