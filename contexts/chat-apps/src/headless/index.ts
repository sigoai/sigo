import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import {
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  listChatAccounts,
  connectChatAccount,
  getPairingCode,
  getPairingLink,
  removeChatAccount,
  activateHere,
  checkLarkSetup,
  updateAllowedGroup,
} from "../client.ts";
import type {
  AllowedGroup,
  ChatAccount,
  ChatCredential,
  PairingCode,
  PairingLink,
} from "../contract.ts";

export { chatAppsSummary, CHAT_APP_GLYPHS } from "./apps.ts";
export { LARK_MARK_LABELS, larkSetupView } from "./lark-setup.ts";
export type {
  LarkMark,
  LarkPairing,
  LarkSetupActions,
  LarkSetupButton,
  LarkSetupState,
  LarkSetupStep,
  LarkSetupView,
  LarkStep,
  LarkStepBody,
  LarkTask,
} from "./lark-setup.ts";
export type { PermissionHint } from "./account-row.ts";
export { useChatAppsPage, type AccountBlock, type ChatAppsPageState } from "./chat-apps-page.ts";

export interface BotChatAccounts {
  readonly queryKey: QueryKey;
  accounts: UseQueryResult<ChatAccount[] | null>;
  connect(credential: ChatCredential): Promise<ChatAccount>;
  pairingLink(accountId: string): Promise<PairingLink>;
  /** Makes a new code for a Lark account. */
  pairingCode(accountId: string): Promise<PairingCode>;
  updateGroup(
    accountId: string,
    groupId: string,
    access: AllowedGroup["access"] | "remove",
  ): Promise<void>;
  remove(accountId: string): Promise<void>;
  activateHere(accountId: string): Promise<void>;
  /** Has the computer read the setup of a Lark account again, and shows what it found. */
  checkLarkSetup(accountId: string, signal: AbortSignal): Promise<void>;
}

/** States that change without the owner doing anything here. */
const PASSING: ReadonlySet<ChatAccount["status"]> = new Set([
  "not_paired",
  "connecting",
  "setup_unfinished",
  "waiting_for_approval",
]);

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
      // Somebody can pair or connect at any moment, and the page goes on by itself.
      state.data?.some(({ status }) => PASSING.has(status)) ? 2_000 : 10_000,
  });
  async function update(change: (saved: ChatAccount[]) => ChatAccount[]) {
    await cache.cancelQueries({ queryKey });
    cache.setQueryData<ChatAccount[] | null>(queryKey, (saved) => change(saved ?? []));
    void cache.invalidateQueries({ queryKey });
  }
  return {
    queryKey,
    accounts,
    checkLarkSetup: async (accountId, signal) => {
      const checked = await checkLarkSetup(rpc, botId, accountId, signal);
      cache.setQueryData<ChatAccount[] | null>(queryKey, (saved) =>
        saved?.map((account) => (account.id === accountId ? checked : account)),
      );
    },
    // Keep credentials and one-time links out of Query's caches.
    connect: async (credential) => {
      const account = await connectChatAccount(rpc, botId, credential);
      await update((saved) => [...saved.filter((other) => other.app !== account.app), account]);
      return account;
    },
    pairingLink: (accountId) => getPairingLink(rpc, accountId),
    pairingCode: (accountId) => getPairingCode(rpc, accountId),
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
      await update((saved) => saved.filter((account) => account.id !== accountId));
    },
  };
}
