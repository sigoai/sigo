import {
  ChatAccountStatus,
  ChatAppsService,
  createDaemonRpcServer,
  createDaemonRpcSession,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { expect, it } from "vitest";

import {
  getPairingLink,
  listChatAccounts,
  removeChatAccount,
  submitTelegramToken,
  activateHere,
} from "./client.ts";

it("pairs a Telegram account using the same link for opening and scanning", async () => {
  const [a, b] = createMemoryCarrierPair();
  const [client, host] = await Promise.all([
    openLocalSession(a, "initiator"),
    openLocalSession(b, "responder"),
  ]);
  const server = createDaemonRpcServer(host);
  const { rpc } = createDaemonRpcSession({
    open: (options) => client.openStream(options),
    isGateError: () => false,
  });
  const account = {
    id: "account",
    botId: "bot",
    app: "telegram",
    name: "Ada",
    username: "ada_bot",
    status: ChatAccountStatus.NOT_PAIRED,
    groups: [],
  };
  const link = { url: "https://t.me/ada_bot?start=code", expiresAtMs: 1_800_000_600_000 };
  server.handleUnary(ChatAppsService.method.submitTelegramToken, ({ botId, token }) => {
    expect([botId, token]).toEqual(["bot", "fixture"]);
    return { account };
  });
  server.handleUnary(ChatAppsService.method.getPairingLink, () => link);
  server.handleUnary(ChatAppsService.method.listChatAccounts, () => ({
    accounts: [{ ...account, status: ChatAccountStatus.CONNECTED }],
  }));
  server.handleUnary(ChatAppsService.method.useHere, ({ accountId }) => {
    expect(accountId).toBe("account");
    return {};
  });
  server.handleUnary(ChatAppsService.method.removeChatAccount, ({ accountId }) => {
    expect(accountId).toBe("account");
    return {};
  });
  try {
    expect(await submitTelegramToken(rpc, "bot", "fixture")).toEqual({
      ...account,
      status: "not_paired",
    });
    expect(await getPairingLink(rpc, "account")).toEqual(link);
    expect(await listChatAccounts(rpc, "bot")).toEqual([{ ...account, status: "connected" }]);
    await activateHere(rpc, "account");
    await removeChatAccount(rpc, "account");
  } finally {
    server.dispose();
    client.close();
    host.close();
  }
});
