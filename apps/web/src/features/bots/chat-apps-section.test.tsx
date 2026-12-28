import { ChatAccountStatus, DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { ChatAppsSection } from "./chat-apps-section.tsx";

const account = {
  id: "account",
  botId: "bot",
  name: "Iris for Payments",
  username: "iris_example_bot",
  app: "telegram",
  status: ChatAccountStatus.NOT_PAIRED,
  groups: [{ id: "group", name: "Payments", access: 1, changeModel: false }],
};

function open(status?: ChatAccountStatus) {
  let current = status;
  let failLink = false;
  const calls = vi.fn((method: string) => {
    switch (method) {
      case "ListChatAccounts":
        return { accounts: current === undefined ? [] : [{ ...account, status: current }] };
      case "SubmitTelegramToken":
        current = account.status;
        return { account };
      case "GetPairingLink":
        if (failLink) throw new Error("no reply");
        return {
          url: "https://t.me/iris_example_bot?start=code",
          expiresAtMs: Date.now() + 600_000,
        };
      case "UpdateAllowedGroup":
        return {};
      case "UseHere":
        current = ChatAccountStatus.CONNECTED;
        return {};
      case "RemoveChatAccount":
        current = undefined;
        return {};
    }
    throw new Error(method);
  });
  const rpc = createFakeRpcClient(({ method }) => calls(method));
  const cache = createTestQueryClient();
  const show = (offline = false) => (
    <QueryClientProvider client={cache}>
      <ChatAppsSection
        rpc={rpc}
        environmentKey="computer"
        bot={{ id: "bot", name: "Iris" }}
        computerName="MacBook Pro"
        offline={offline}
        onTryAgain={vi.fn()}
      />
    </QueryClientProvider>
  );
  const view = render(show());
  return {
    calls,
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

const button = (name: string) => screen.findByRole("button", { name });

test("the owner sees the disclosure, checks a masked token and pairs with the same link they can scan", async () => {
  const { user, pair } = open();
  await user.click(await button("Add chat app"));
  await user.click(await button("Telegram"));
  expect(screen.getByText(/Telegram keeps your messages/)).toBeVisible();
  expect(screen.getByText(/Anyone with your Telegram account/)).toBeVisible();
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
  await user.click(await button("Telegram"));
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
  [ChatAccountStatus.TOKEN_NEEDED, "Token needed", /Enter your token here/, "Enter token"],
  [
    ChatAccountStatus.TOKEN_REJECTED,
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
  expect(await button("Remove...")).toBeDisabled();
});

test("removal requires a deliberate confirmation and clears the account", async () => {
  const { user, calls } = open(ChatAccountStatus.CONNECTED);
  await user.click(await button("Remove..."));
  expect(screen.getByText(/Iris stops answering @iris_example_bot immediately/)).toBeVisible();
  await user.keyboard("{Enter}");
  expect(calls).not.toHaveBeenCalledWith("RemoveChatAccount");
  await user.click(await button("Remove"));
  expect(await screen.findByText(/Iris no longer answers/)).toBeVisible();
  expect(await button("Add chat app")).toBeEnabled();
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
  await user.click(await button("Telegram"));
  await user.type(screen.getByLabelText("Bot token"), "fixture");
  setLinkFailure(true);
  await user.click(await button("Check token"));
  expect(await screen.findByText(/Could not get a pairing link/)).toBeVisible();
  expect(screen.queryByLabelText("Bot token")).toBeNull();
  setLinkFailure(false);
  await user.click(await button("Open in Telegram"));
  expect(await screen.findByText("Pair with Iris for Payments")).toBeVisible();
  expect(calls.mock.calls.filter(([method]) => method === "SubmitTelegramToken")).toHaveLength(1);
});

test("group reads require explicit confirmation and removal is a separate action", async () => {
  const { user, calls } = open(ChatAccountStatus.CONNECTED);
  await user.click(await button("Payments access, Answer only"));
  await user.click(screen.getByRole("radio", { name: /Can read/ }));
  expect(calls).not.toHaveBeenCalledWith("UpdateAllowedGroup");
  await user.click(await button("Allow reads"));
  expect(calls).toHaveBeenCalledWith("UpdateAllowedGroup");
});
