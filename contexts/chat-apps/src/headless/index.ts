import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import {
  listChatAccounts,
  submitTelegramToken,
  getPairingLink,
  removeChatAccount,
} from "../client.ts";
import type { ChatAccount, PairingLink } from "../contract.ts";

export interface BotChatAccounts {
  accounts: UseQueryResult<ChatAccount[]>;
  submitToken(token: string): Promise<ChatAccount>;
  pairingLink(accountId: string): Promise<PairingLink>;
  remove(accountId: string): Promise<void>;
}

export function useBotChatAccounts(
  key: string,
  rpc: DaemonRpcClient,
  botId: string,
): BotChatAccounts {
  const cache = useQueryClient();
  const queryKey = queryKeys.environment(key, "chat-apps", botId);
  const accounts = useQuery({
    queryKey,
    queryFn: ({ signal }) => listChatAccounts(rpc, botId, signal),
    refetchInterval: ({ state }) =>
      state.data?.some((account) => account.status === "not_paired") ? 2_000 : false,
  });
  const refresh = () => cache.invalidateQueries({ queryKey });
  return {
    accounts,
    // Keep credentials and one-time links out of Query's caches.
    submitToken: (token) => submitTelegramToken(rpc, botId, token).finally(refresh),
    pairingLink: (accountId) => getPairingLink(rpc, accountId),
    remove: (accountId) => removeChatAccount(rpc, accountId).finally(refresh),
  };
}
