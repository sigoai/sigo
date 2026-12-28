import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import {
  listChatAccounts,
  submitTelegramToken,
  getPairingLink,
  removeChatAccount,
  activateHere,
  updateAllowedGroup,
} from "../client.ts";
import type { AllowedGroup, ChatAccount, PairingLink } from "../contract.ts";

export { useTelegramSetup, type TelegramSetup } from "./telegram-setup.ts";

export interface BotChatAccounts {
  accounts: UseQueryResult<ChatAccount[] | null>;
  submitToken(token: string): Promise<ChatAccount>;
  pairingLink(accountId: string): Promise<PairingLink>;
  updateGroup(
    accountId: string,
    groupId: string,
    access: AllowedGroup["access"] | "remove",
  ): Promise<void>;
  remove(accountId: string): Promise<void>;
  activateHere(accountId: string): Promise<void>;
}

export function useBotChatAccounts(
  key: string,
  rpc: DaemonRpcClient,
  botId: string,
  enabled = true,
): BotChatAccounts {
  const cache = useQueryClient();
  const queryKey = queryKeys.environment(key, "chat-apps", botId);
  const accounts = useQuery<ChatAccount[] | null>({
    queryKey,
    enabled,
    queryFn: ({ signal }) => listChatAccounts(rpc, botId, signal),
    refetchInterval: ({ state }) =>
      state.data?.some(
        (account) => account.status === "not_paired" || account.status === "connecting",
      )
        ? 2_000
        : 10_000,
  });
  async function update(saved: ChatAccount[]) {
    await cache.cancelQueries({ queryKey });
    cache.setQueryData(queryKey, saved);
    void cache.invalidateQueries({ queryKey });
  }
  return {
    accounts,
    // Keep credentials and one-time links out of Query's caches.
    submitToken: async (token) => {
      const account = await submitTelegramToken(rpc, botId, token);
      await update([account]);
      return account;
    },
    pairingLink: (accountId) => getPairingLink(rpc, accountId),
    activateHere: async (accountId) => {
      await activateHere(rpc, accountId);
      await cache.invalidateQueries({ queryKey });
    },
    updateGroup: async (accountId, groupId, access) => {
      try {
        await updateAllowedGroup(rpc, accountId, groupId, access);
      } catch (error) {
        // Without a reply, the previous access may already be unsafe to show.
        await cache.cancelQueries({ queryKey });
        cache.setQueryData(queryKey, null);
        await cache.invalidateQueries({ queryKey });
        throw error;
      }
      await cache.cancelQueries({ queryKey });
      cache.setQueryData<ChatAccount[]>(queryKey, (saved) =>
        saved?.map((account) => {
          if (account.id !== accountId) return account;
          const groups =
            access === "remove"
              ? account.groups.filter((group) => group.id !== groupId)
              : account.groups.map((group) =>
                  group.id === groupId ? { ...group, access } : group,
                );
          return { ...account, groups };
        }),
      );
      void cache.invalidateQueries({ queryKey });
    },
    remove: async (accountId) => {
      await removeChatAccount(rpc, accountId);
      await update([]);
    },
  };
}
