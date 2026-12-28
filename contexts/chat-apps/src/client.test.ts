import {
  ChatAccountStatus,
  ChatAppsService,
  LarkRegion,
  createDaemonRpcServer,
  createDaemonRpcSession,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { expect, it } from "vitest";

import {
  getPairingLink,
  listChatAccounts,
  removeChatAccount,
  connectChatAccount,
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
    app: { case: "telegram", value: { username: "ada_bot" } },
    name: "Ada",
    status: ChatAccountStatus.NOT_PAIRED,
    groups: [],
  } as const;
  const paired = {
    id: "account",
    botId: "bot",
    app: "telegram",
    name: "Ada",
    username: "ada_bot",
    groups: [],
  };
  const link = { url: "https://t.me/ada_bot?start=code", expiresAtMs: 1_800_000_600_000 };
  server.handleUnary(ChatAppsService.method.connectChatAccount, ({ botId, credential }) => {
    expect([botId, credential]).toMatchObject([
      "bot",
      { case: "telegram", value: { token: "fixture" } },
    ]);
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
    expect(await connectChatAccount(rpc, "bot", { app: "telegram", token: "fixture" })).toEqual({
      ...paired,
      status: "not_paired",
    });
    expect(await getPairingLink(rpc, "account")).toEqual(link);
    expect(await listChatAccounts(rpc, "bot")).toEqual([{ ...paired, status: "connected" }]);
    await activateHere(rpc, "account");
    await removeChatAccount(rpc, "account");
  } finally {
    server.dispose();
    client.close();
    host.close();
  }
});

it("reads an account of each chat app with what only that one has", async () => {
  const rpc = createFakeRpcClient(() => ({
    accounts: [
      {
        id: "a",
        botId: "bot",
        name: "Ada",
        status: ChatAccountStatus.USED_ELSEWHERE_WEBHOOK,
        groups: [],
        app: { case: "telegram", value: { username: "ada_bot" } },
      },
      {
        id: "b",
        botId: "bot",
        name: "Ada for Payments",
        status: ChatAccountStatus.CREDENTIAL_NEEDED,
        groups: [],
        app: { case: "lark", value: { region: LarkRegion.FEISHU } },
      },
    ],
  }));
  const [telegram, lark] = await listChatAccounts(rpc, "bot");
  expect(telegram).toMatchObject({ app: "telegram", status: "used_elsewhere_webhook" });
  expect(lark).toMatchObject({ app: "lark", region: "feishu", status: "credential_needed" });
});

it("refuses an account whose status its chat app does not have", async () => {
  const rpc = createFakeRpcClient(() => ({
    accounts: [
      {
        id: "b",
        botId: "bot",
        name: "Ada for Payments",
        status: ChatAccountStatus.USED_ELSEWHERE_WEBHOOK,
        groups: [],
        app: { case: "lark", value: { region: LarkRegion.LARK } },
      },
    ],
  }));
  await expect(listChatAccounts(rpc, "bot")).rejects.toThrow("Invalid option");
});
