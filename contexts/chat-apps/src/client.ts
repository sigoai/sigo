import {
  ChatAccountStatus,
  GroupAccess,
  ChatAppsService,
  type ChatAccount as WireAccount,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import {
  chatAccountSchema,
  pairingLinkSchema,
  type ChatAccount,
  type AllowedGroup,
  type PairingLink,
} from "./contract.ts";

const statuses: Partial<Record<number, ChatAccount["status"]>> = {
  [ChatAccountStatus.NOT_PAIRED]: "not_paired",
  [ChatAccountStatus.CONNECTED]: "connected",
  [ChatAccountStatus.CONNECTING]: "connecting",
  [ChatAccountStatus.TOKEN_NEEDED]: "token_needed",
  [ChatAccountStatus.TOKEN_REJECTED]: "token_rejected",
  [ChatAccountStatus.USED_ELSEWHERE_WEBHOOK]: "used_elsewhere_webhook",
  [ChatAccountStatus.USED_ELSEWHERE_POLLING]: "used_elsewhere_polling",
};

function decodeAccount(account: WireAccount | undefined, botId: string): ChatAccount {
  if (!account || account.botId !== botId) throw new Error("Check the Bot and try again.");
  const groups = account.groups.map((group) => ({
    ...group,
    access:
      group.access === GroupAccess.READ
        ? "read"
        : group.access === GroupAccess.ANSWER_ONLY
          ? "answer_only"
          : undefined,
  }));
  return chatAccountSchema.parse({ ...account, status: statuses[account.status], groups });
}

export async function listChatAccounts(
  rpc: DaemonRpcClient,
  botId: string,
  signal?: AbortSignal,
): Promise<ChatAccount[]> {
  const response = await rpc.unary(
    ChatAppsService.method.listChatAccounts,
    { botId },
    signal && { signal },
  );
  return response.accounts.map((account) => decodeAccount(account, botId));
}

export async function submitTelegramToken(
  rpc: DaemonRpcClient,
  botId: string,
  token: string,
): Promise<ChatAccount> {
  const response = await rpc.unary(ChatAppsService.method.submitTelegramToken, { botId, token });
  return decodeAccount(response.account, botId);
}

export async function getPairingLink(
  rpc: DaemonRpcClient,
  accountId: string,
): Promise<PairingLink> {
  const response = await rpc.unary(ChatAppsService.method.getPairingLink, { accountId });
  const result = pairingLinkSchema.safeParse(response);
  if (!result.success) throw new Error("Ask the computer for a new pairing link.");
  return result.data;
}

export async function activateHere(rpc: DaemonRpcClient, accountId: string): Promise<void> {
  await rpc.unary(ChatAppsService.method.useHere, { accountId });
}

export async function removeChatAccount(rpc: DaemonRpcClient, accountId: string): Promise<void> {
  await rpc.unary(ChatAppsService.method.removeChatAccount, { accountId });
}

export async function updateAllowedGroup(
  rpc: DaemonRpcClient,
  accountId: string,
  groupId: string,
  access: AllowedGroup["access"] | "remove",
): Promise<void> {
  await rpc.unary(ChatAppsService.method.updateAllowedGroup, {
    accountId,
    groupId,
    change:
      access === "remove"
        ? { case: "remove", value: true }
        : { case: "access", value: access === "read" ? GroupAccess.READ : GroupAccess.ANSWER_ONLY },
  });
}
