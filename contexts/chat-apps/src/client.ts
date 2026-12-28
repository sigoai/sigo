import {
  ChatAccountStatus,
  GroupAccess,
  ChatAppsService,
  LarkRegion,
  LarkVersionState,
  type ChatAccount as WireAccount,
  type LarkSetup as WireSetup,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import {
  chatAccountSchema,
  pairingCodeSchema,
  pairingLinkSchema,
  type AllowedGroup,
  type ChatAccount,
  type ChatCredential,
  type LarkAccount,
  type PairingCode,
  type PairingLink,
} from "./contract.ts";

const statuses: Partial<Record<number, ChatAccount["status"]>> = {
  [ChatAccountStatus.NOT_PAIRED]: "not_paired",
  [ChatAccountStatus.CONNECTED]: "connected",
  [ChatAccountStatus.CONNECTING]: "connecting",
  [ChatAccountStatus.CREDENTIAL_NEEDED]: "credential_needed",
  [ChatAccountStatus.CREDENTIAL_REJECTED]: "credential_rejected",
  [ChatAccountStatus.USED_ELSEWHERE_WEBHOOK]: "used_elsewhere_webhook",
  [ChatAccountStatus.USED_ELSEWHERE_POLLING]: "used_elsewhere_polling",
  [ChatAccountStatus.SETUP_UNFINISHED]: "setup_unfinished",
  [ChatAccountStatus.WAITING_FOR_APPROVAL]: "waiting_for_approval",
  [ChatAccountStatus.TURNED_OFF]: "turned_off",
};

const versionStates: Partial<Record<number, string>> = {
  [LarkVersionState.NONE]: "none",
  [LarkVersionState.WAITING]: "waiting",
  [LarkVersionState.REFUSED]: "refused",
  [LarkVersionState.PUBLISHED]: "published",
};

const regions: Readonly<Record<LarkAccount["region"], LarkRegion>> = {
  lark: LarkRegion.LARK,
  feishu: LarkRegion.FEISHU,
};

function decodeSetup({ permissions, version }: WireSetup) {
  return {
    ...(permissions && { missingPermissions: permissions.missing }),
    ...(version && { version: { ...version, state: versionStates[version.state] } }),
  };
}

function decodeApp(app: WireAccount["app"]) {
  switch (app.case) {
    case "telegram":
      return { app: app.case, username: app.value.username };
    case "lark":
      return {
        app: app.case,
        region:
          app.value.region === LarkRegion.LARK
            ? "lark"
            : app.value.region === LarkRegion.FEISHU
              ? "feishu"
              : undefined,
        appId: app.value.appId,
        ...(app.value.setup && { setup: decodeSetup(app.value.setup) }),
      };
    case undefined:
      return {};
  }
}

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
  return chatAccountSchema.parse({
    ...account,
    ...decodeApp(account.app),
    status: statuses[account.status],
    groups,
  });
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

export async function connectChatAccount(
  rpc: DaemonRpcClient,
  botId: string,
  credential: ChatCredential,
): Promise<ChatAccount> {
  const response = await rpc.unary(ChatAppsService.method.connectChatAccount, {
    botId,
    credential:
      credential.app === "telegram"
        ? { case: "telegram", value: { token: credential.token } }
        : {
            case: "lark",
            value: {
              region: regions[credential.region],
              appId: credential.appId,
              appSecret: credential.appSecret,
            },
          },
  });
  return decodeAccount(response.account, botId);
}

/** Has the computer read the setup of a Lark account again. */
export async function checkLarkSetup(
  rpc: DaemonRpcClient,
  botId: string,
  accountId: string,
  signal?: AbortSignal,
): Promise<ChatAccount> {
  const response = await rpc.unary(
    ChatAppsService.method.checkLarkSetup,
    { accountId },
    signal && { signal },
  );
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

/** The same for Lark. Every call makes a new code, and the one before it is worth nothing. */
export async function getPairingCode(
  rpc: DaemonRpcClient,
  accountId: string,
): Promise<PairingCode> {
  const response = await rpc.unary(ChatAppsService.method.getPairingLink, { accountId });
  const result = pairingCodeSchema.safeParse(response);
  if (!result.success) throw new Error("Ask the computer for a new pairing code.");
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
