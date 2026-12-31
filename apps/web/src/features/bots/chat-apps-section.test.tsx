import { ChatAccountStatus, DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { ChatAppsPage } from "./chat-apps-section.tsx";

const account = {
  id: "account",
  botId: "bot",
  name: "Iris for Payments",
  app: { case: "telegram", value: { username: "iris_example_bot" } },
  status: ChatAccountStatus.NOT_PAIRED,
  groups: [{ id: "group", name: "Payments", access: 1, changeModel: false }],
};

const lark = {
  id: "lark-account",
  botId: "bot",
  name: "Iris for Lark",
  app: {
    case: "lark",
    value: {
      region: 1,
      appId: "cli_sample",
      setup: { permissions: { missing: [] as string[] } },
    },
  },
  status: ChatAccountStatus.CONNECTED,
  groups: [{ id: "lark-group", name: "Release", access: 2, changeModel: false }],
};

function open(
  status?: ChatAccountStatus,
  failWrite = false,
  groups = account.groups,
  others: (typeof lark)[] = [],
) {
  let current = status;
  let failLink = false;
  let failRefresh = false;
  let allowed = false;
  const calls = vi.fn((method: string, input?: Record<string, unknown>) => {
    switch (method) {
      case "ListChatAccounts":
        if (failRefresh) throw new Error("no reply");
        return {
          accounts: [
            ...(current === undefined ? [] : [{ ...account, status: current, groups }]),
            ...others,
          ],
        };
      case "ConnectChatAccount":
        current = account.status;
        return { account };
      case "GetPairingLink":
        if (failLink) throw new Error("no reply");
        return {
          url: "https://t.me/iris_example_bot?start=code",
          expiresAtMs: Date.now() + 600_000,
        };
      case "UpdateAllowedGroup":
        failRefresh = true;
        if (failWrite) throw new Error("no reply");
        if (input?.accountId !== account.id) throw new Error("Unknown account");
        if (input?.change && typeof input.change === "object" && "case" in input.change) {
          if (input.change.case === "remove") {
            groups = groups.filter((group) => group.id !== input.groupId);
          } else if ("value" in input.change && input.change.value === 2) {
            groups = groups.map((group) =>
              group.id === input.groupId ? { ...group, access: 2 } : group,
            );
          }
        }
        return {};
      case "CheckLarkSetup":
        if (allowed) others = [lark];
        return { account: others[0] };
      case "UseHere":
        current = ChatAccountStatus.CONNECTED;
        return {};
      case "RemoveChatAccount":
        current = undefined;
        return {};
    }
    throw new Error(method);
  });
  const rpc = createFakeRpcClient(({ method, input }) =>
    method === "UpdateAllowedGroup" ? calls(method, input) : calls(method),
  );
  const cache = createTestQueryClient();
  const show = (offline = false) => (
    <QueryClientProvider client={cache}>
      <ChatAppsPage
        rpc={rpc}
        environmentKey="computer"
        bot={{ id: "bot", name: "Iris" }}
        computerName="MacBook Pro"
        offline={offline}
        onTryAgain={vi.fn()}
        outsideConversations={undefined}
        onOpenOutside={vi.fn()}
        onOpenModel={vi.fn()}
        onBack={vi.fn()}
      />
    </QueryClientProvider>
  );
  const view = render(show());
  return {
    calls,
    recover: () => {
      failRefresh = false;
      return cache.refetchQueries();
    },
    allowInLark: () => {
      allowed = true;
      return cache.refetchQueries();
    },
    setLinkFailure: (fail: boolean) => {
      failLink = fail;
    },
    user: userEvent.setup(),
    setOffline: (offline: boolean) => view.rerender(show(offline)),
    pair: (next: ChatAccountStatus = ChatAccountStatus.CONNECTED) => {
      current = next;
      return cache.refetchQueries();
    },
  };
}

const button = (name: string | RegExp) => screen.findByRole("button", { name });

test("the owner sees the disclosure, checks a masked token and pairs with the same link they can scan", async () => {
  const { user, pair } = open();
  await user.click(await button("Add chat app"));
  await user.click(await button(/^Telegram/u));
  expect(screen.getByText(/Telegram keeps your messages/)).toBeVisible();
  expect(screen.getByText(/Anyone with your Telegram account/)).toBeVisible();
  expect(
    screen.getByText(
      "For a conversation per topic, turn on topics in private chats in BotFather. Each topic of your chat with Iris is then a conversation of its own.",
    ),
  ).toBeVisible();
  const token = screen.getByLabelText("Bot token");
  expect(token).toHaveAttribute("type", "password");
  expect(await button("Check token")).toBeDisabled();
  await user.type(token, "fixture");
  await user.click(await button("Check token"));
  expect(await screen.findByText("Pair with Iris for Payments")).toBeVisible();
  expect(screen.getByRole("img", { name: /QR code/ })).toBeVisible();
  expect(screen.getByRole("link", { name: "Open in Telegram" })).toHaveAttribute(
    "href",
    "https://t.me/iris_example_bot?start=code",
  );
  await pair();
  expect(await screen.findByText("Paired. Send Iris a message in Telegram.")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Connected")).toBeVisible();
});

test("a rejected token stays masked for correction and an offline computer preserves it", async () => {
  const { user, calls, setOffline } = open();
  await user.click(await button("Add chat app"));
  await user.click(await button(/^Telegram/u));
  const token = screen.getByLabelText("Bot token");
  await user.type(token, "fixture");
  calls.mockImplementationOnce(() => {
    throw new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "", "Telegram rejected this token.");
  });
  await user.click(await button("Check token"));
  expect(await screen.findByText(/Telegram rejected this token/)).toBeVisible();
  expect(token).toHaveValue("fixture");
  setOffline(true);
  expect(await screen.findByRole("heading", { name: "Computer offline" })).toBeVisible();
  expect(token).toHaveValue("fixture");
  setOffline(false);
  await user.click(await button("Check token"));
  expect(await screen.findByText("Pair with Iris for Payments")).toBeVisible();
});

test.each([
  [ChatAccountStatus.CREDENTIAL_NEEDED, "Token needed", /Enter your token here/, "Enter token"],
  [
    ChatAccountStatus.CREDENTIAL_REJECTED,
    "Token rejected",
    /Telegram rejected the token/,
    "Enter token",
  ],
  [
    ChatAccountStatus.USED_ELSEWHERE_POLLING,
    "Used elsewhere",
    /Another program is fetching/,
    "Enter token",
  ],
] as const)("shows the next step for Telegram status %s", async (status, title, help, action) => {
  const { user } = open(status);
  expect(await screen.findByText(title)).toBeVisible();
  expect(screen.getByText(help)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Use here" })).toBeNull();
  await user.click(await button(action));
  expect(screen.getByText(/Get a new token for @iris_example_bot/)).toBeVisible();
});

test("a connection in progress shows the reconnecting state", async () => {
  open(ChatAccountStatus.CONNECTING);
  expect(await screen.findByText("Connecting")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Use here" })).toBeNull();
});

test("a webhook found during pairing returns the owner to the recovery action", async () => {
  const { user, pair, calls } = open(ChatAccountStatus.NOT_PAIRED);
  await user.click(await button("Open in Telegram"));
  expect(await screen.findByText("Pair with Iris for Payments")).toBeVisible();
  await pair(ChatAccountStatus.USED_ELSEWHERE_WEBHOOK);
  expect(await button("Use here")).toBeEnabled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls).not.toHaveBeenCalledWith("UseHere");
});

test("a webhook requires explicit confirmation before using Telegram here", async () => {
  const { user, calls } = open(ChatAccountStatus.USED_ELSEWHERE_WEBHOOK);
  expect(await screen.findByText("Used elsewhere")).toBeVisible();
  expect(screen.getByText(/A webhook receives/)).toBeVisible();
  await user.click(await button("Use here"));
  expect(screen.getByText(/The other app will stop receiving/)).toBeVisible();
  expect(calls).toHaveBeenCalledTimes(1);
  await user.click(await button("Use here"));
  expect(await screen.findByText("Connected")).toBeVisible();
  expect(calls.mock.calls.filter(([method]) => method === "UseHere")).toHaveLength(1);
});

test("an offline computer keeps the last account visible and blocks changes", async () => {
  const { setOffline } = open(ChatAccountStatus.CONNECTED);
  await screen.findByText("Connected");
  setOffline(true);
  expect(screen.getByText("Computer offline")).toBeVisible();
  expect(screen.getByText("@iris_example_bot")).toBeVisible();
  expect(await button("Remove Telegram...")).toBeDisabled();
});

test("removal requires a deliberate confirmation and clears the account", async () => {
  const { user, calls } = open(ChatAccountStatus.CONNECTED);
  await user.click(await button("Remove Telegram..."));
  expect(screen.getByText(/Iris stops answering @iris_example_bot immediately/)).toBeVisible();
  await user.keyboard("{Enter}");
  expect(calls).not.toHaveBeenCalledWith("RemoveChatAccount");
  await user.click(await button("Remove"));
  expect(await screen.findByText(/Iris no longer answers/)).toBeVisible();
  expect(await button("Add chat app")).toBeEnabled();
});

test("each account is a block of its own that ends with its own removal", async () => {
  const { user, setOffline } = open(ChatAccountStatus.CONNECTED, false, account.groups, [lark]);
  const telegram = within(await screen.findByRole("region", { name: "Telegram" }));
  const other = within(screen.getByRole("region", { name: "Lark" }));
  expect(telegram.getByText("@iris_example_bot")).toBeVisible();
  expect(telegram.getByText("Payments")).toBeVisible();
  expect(telegram.queryByText("Release")).toBeNull();
  expect(other.getByText("Iris for Lark")).toBeVisible();
  expect(other.getByText("Release")).toBeVisible();
  expect(telegram.getAllByRole("button").at(-1)).toHaveTextContent("Remove Telegram...");
  expect(other.getAllByRole("button").at(-1)).toHaveTextContent("Remove Lark...");

  // One computer holds both, so what to do about it is said once.
  setOffline(true);
  expect(screen.getAllByText("Computer offline")).toHaveLength(2);
  expect(screen.getAllByText(/Wake MacBook Pro/)).toHaveLength(1);
  setOffline(false);

  await user.click(await button("Remove Telegram..."));
  await user.click(await button("Remove"));
  expect(await screen.findByText(/Iris no longer answers on Telegram/)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Telegram" })).toBeNull();
  expect(screen.getByRole("region", { name: "Lark" })).toBeVisible();
});

test("permissions that Lark does not allow yet are named where they matter", async () => {
  const missing = ["im:message.group_msg", "im:message:readonly", "im:resource"];
  const setup = { permissions: { missing } };
  const app = { case: "lark", value: { ...lark.app.value, setup } };
  const { calls, allowInLark } = open(undefined, false, [], [{ ...lark, app }]);
  const account = within(await screen.findByRole("region", { name: "Lark" }));
  expect(account.getByText("Connected")).toBeVisible();
  expect(account.getByText(/Every message to Iris needs a mention/)).toBeVisible();
  expect(
    account.getByText(
      "Iris does not get the pictures and files you send. To read them, Lark has to allow im:resource.",
    ),
  ).toBeVisible();
  expect(account.getByText(/after an interruption it may answer late/)).toBeVisible();
  const links = account.getAllByRole("link", { name: "Allow in Lark" });
  const page = "https://open.larksuite.com/app/cli_sample/auth";
  const more = "op_from=openapi&token_type=tenant";
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    `${page}?q=im%3Aresource&${more}`,
    `${page}?q=im%3Amessage%3Areadonly&${more}`,
    `${page}?q=im%3Amessage.group_msg&${more}`,
  ]);
  // It is noticed by itself once it is allowed.
  await vi.waitFor(() => expect(calls).toHaveBeenCalledWith("CheckLarkSetup"));
  expect(account.getByText(/Every message to Iris needs a mention/)).toBeVisible();
  await allowInLark();
  await waitFor(() => expect(account.queryByText(/needs a mention/)).toBeNull());
  expect(account.queryByText(/may answer late/)).toBeNull();
  expect(account.queryByText(/does not get the pictures/)).toBeNull();
  expect(account.getByText("Release")).toBeVisible();
});

test("an expired link cannot be opened and asking for another replaces it", async () => {
  const { user, calls } = open(ChatAccountStatus.NOT_PAIRED);
  await screen.findByText("Not paired yet");
  calls.mockImplementationOnce(() => ({
    url: "https://t.me/iris_example_bot?start=old",
    expiresAtMs: Date.now() - 1,
  }));
  await user.click(await button("Open in Telegram"));
  expect(await screen.findByText("Pairing link expired")).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
  await user.click(await button("Get a new link"));
  expect(await screen.findByRole("link", { name: "Open in Telegram" })).toHaveAttribute(
    "href",
    "https://t.me/iris_example_bot?start=code",
  );
});

test("the owner can retry a failed link request without submitting another token", async () => {
  const { user, calls, setLinkFailure } = open();
  await user.click(await button("Add chat app"));
  await user.click(await button(/^Telegram/u));
  await user.type(screen.getByLabelText("Bot token"), "fixture");
  setLinkFailure(true);
  await user.click(await button("Check token"));
  expect(await screen.findByText(/Could not get a pairing link/)).toBeVisible();
  expect(screen.queryByLabelText("Bot token")).toBeNull();
  setLinkFailure(false);
  await user.click(await button("Open in Telegram"));
  expect(await screen.findByText("Pair with Iris for Payments")).toBeVisible();
  expect(calls.mock.calls.filter(([method]) => method === "ConnectChatAccount")).toHaveLength(1);
});

test("a confirmed read grant survives a failed refresh", async () => {
  const { user, calls } = open(ChatAccountStatus.CONNECTED);
  await user.click(await button("Payments access, Answer only"));
  await user.click(screen.getByRole("radio", { name: /Can read/ }));
  expect(calls).not.toHaveBeenCalledWith("UpdateAllowedGroup", expect.anything());
  await user.click(await button("Allow reads"));
  expect(calls).toHaveBeenCalledWith("UpdateAllowedGroup", {
    accountId: "account",
    groupId: "group",
    change: { case: "access", value: 2 },
  });
  await screen.findByText("Could not read Chat apps");
  expect(await button("Payments access, Can read")).toBeDisabled();
});

test("a lost write reply and failed refresh leave access unknown until the next successful read", async () => {
  const { user, recover } = open(ChatAccountStatus.CONNECTED, true);
  await user.click(await button("Payments access, Answer only"));
  await user.click(screen.getByRole("radio", { name: /Can read/ }));
  await user.click(await button("Allow reads"));
  await screen.findByText("Group access is unknown. Try again to check the current access.");
  expect(screen.queryByText("Answer only")).toBeNull();
  expect(await button("Try again")).toBeEnabled();
  await recover();
  expect(await button("Payments access, Answer only")).toBeEnabled();
});

test("same-name groups have distinct confirmations and removal survives a failed refresh", async () => {
  const { user, calls } = open(ChatAccountStatus.CONNECTED, false, [
    { id: "group-a12345678", name: "Payments", access: 1, changeModel: false },
    { id: "group-two-87654321", name: "Payments", access: 1, changeModel: false },
    { id: "group-b12345678", name: "Payments", access: 1, changeModel: false },
  ]);
  expect(await button("Payments (a12345678) access, Answer only")).toBeEnabled();
  expect(await button("Payments (b12345678) access, Answer only")).toBeEnabled();
  await user.click(await button("Payments (87654321) access, Answer only"));
  expect(screen.getByText("Access for Payments (87654321)")).toBeVisible();
  await user.click(await button("Remove group..."));
  expect(screen.getByText("Remove Payments (87654321)?")).toBeVisible();
  await user.click(await button("Remove group"));
  expect(calls).toHaveBeenCalledWith("UpdateAllowedGroup", {
    accountId: "account",
    groupId: "group-two-87654321",
    change: { case: "remove", value: true },
  });
  await screen.findByText("Could not read Chat apps");
  expect(screen.queryByText("Payments (87654321)")).toBeNull();
  expect(screen.getAllByText(/^Payments \(/)).toHaveLength(2);
});
