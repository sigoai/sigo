import {
  ChatAccountStatus,
  DaemonRpcError,
  LarkVersionState,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

import { ChatAppsPage } from "./chat-apps-section.tsx";

const EVENTS = [
  "im.message.receive_v1",
  "im.chat.member.bot.added_v1",
  "im.chat.member.bot.deleted_v1",
];
const CHAT = "https://applink.larksuite.com/client/bot/open?appId=cli_sample";
const CONSOLE = "https://open.larksuite.com/app/cli_sample";

afterEach(() => {
  vi.useRealTimers();
});

interface Setup {
  permissions?: { missing: string[] };
  version?: { state: LarkVersionState; name: string; missingEvents: string[] };
}

const published = (missingEvents: string[] = []) => ({
  state: LarkVersionState.PUBLISHED,
  name: "1.0.0",
  missingEvents,
});

function account(status: ChatAccountStatus, setup?: Setup) {
  return {
    id: "lark-account",
    botId: "bot",
    name: "Iris for Payments",
    app: { case: "lark", value: { region: 1, appId: "cli_sample", ...(setup && { setup }) } },
    status,
    groups: [],
  };
}

function open(first?: ReturnType<typeof account>, afterCheck?: ReturnType<typeof account>) {
  let current = first;
  let next = afterCheck;
  let refusal: DaemonRpcError | undefined;
  const credentials: unknown[] = [];
  const codes = ["482719", "000123", "777777"];
  let unreachable = false;
  const rpc = createFakeRpcClient(({ method, input }) => {
    switch (method) {
      case "ListChatAccounts":
        return { accounts: current ? [current] : [] };
      case "ConnectChatAccount":
        credentials.push(input.credential);
        if (refusal) throw refusal;
        current = account(ChatAccountStatus.SETUP_UNFINISHED);
        return { account: current };
      case "CheckLarkSetup":
        current = next ?? current;
        return { account: current };
      case "GetPairingLink": {
        if (unreachable) throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "no");
        return { url: CHAT, code: codes.shift(), expiresAtMs: Date.now() + 600_000 };
      }
    }
    throw new Error(method);
  });
  const cache = createTestQueryClient();
  const onTryAgain = vi.fn();
  const show = (offline = false) => (
    <QueryClientProvider client={cache}>
      <ChatAppsPage
        rpc={rpc}
        environmentKey="computer"
        bot={{ id: "bot", name: "Iris" }}
        computerName="MacBook Pro"
        offline={offline}
        onTryAgain={onTryAgain}
        outsideConversations={undefined}
        onOpenOutside={vi.fn()}
        onOpenModel={vi.fn()}
        onBack={vi.fn()}
      />
    </QueryClientProvider>
  );
  const user = userEvent.setup();
  const view = render(show());
  return {
    user,
    credentials,
    onTryAgain,
    refuse: (status?: StatusCode, code = "") => {
      refusal = status === undefined ? undefined : new DaemonRpcError(status, code, "no");
    },
    lose: (lost: boolean) => {
      unreachable = lost;
    },
    setOffline: (offline: boolean) => view.rerender(show(offline)),
    become: async (later: ReturnType<typeof account>) => {
      current = later;
      next = later;
      await cache.refetchQueries();
    },
  };
}

const button = (name: string | RegExp) => screen.findByRole("button", { name });

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await button("Add chat app"));
  await user.click(await button(/^Lark/u));
  await user.type(screen.getByLabelText("App ID"), "cli_sample");
  await user.type(screen.getByLabelText("App Secret"), "fixture");
}

/** The mark and the text of a row of the third step. */
function task(name: string) {
  const row = screen.getByText(name).closest("li");
  if (!row) throw new Error(`No row for ${name}`);
  return { mark: within(row).getByRole("img").getAttribute("aria-label"), row };
}

test("the choice says what each app asks, and one that is there offers the other by name", async () => {
  const { user, become } = open();
  await user.click(await button("Add chat app"));
  expect(await button(/BotFather and paste its token/u)).toBeVisible();
  expect(
    await button(/administrator may have to approve it\. Feishu is not supported yet/u),
  ).toBeVisible();
  await user.click(await button("Cancel"));
  await become(account(ChatAccountStatus.CONNECTED));
  await user.click(await button("Add Telegram"));
  expect(screen.getByText("Connect Telegram")).toBeVisible();
});

test("everything that is accepted stands there before Connect, and the values lead to the console", async () => {
  const { user, credentials } = open();
  await user.click(await button("Add chat app"));
  await user.click(await button(/^Lark/u));
  expect(screen.getByText(/Lark sends MacBook Pro all messages of Iris's groups/u)).toBeVisible();
  const terms = screen.getByText(/Use this app for Iris only/u);
  expect(terms).toHaveTextContent("a second program would take some of its messages");
  expect(terms).toHaveTextContent("they are not end-to-end encrypted");
  expect(terms).toHaveTextContent("Anyone with your Lark account can speak to Iris as you");
  expect(screen.getByRole("link", { name: "Open Lark Developer Console" })).toHaveAttribute(
    "href",
    "https://open.larksuite.com/app",
  );
  await user.click(await button("Copy permissions"));
  await button("Copied");
  const copied: unknown = JSON.parse(await navigator.clipboard.readText());
  expect(copied).toMatchObject({ scopes: { user: [] } });
  expect(copied).toHaveProperty("scopes.tenant.length", 11);

  expect(await button("Connect")).toBeDisabled();
  await user.type(screen.getByLabelText("App ID"), " cli_sample ");
  expect(screen.getByLabelText("App Secret")).toHaveAttribute("type", "password");
  await user.type(screen.getByLabelText("App Secret"), "fixture");
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  expect(await screen.findByText("as Iris for Payments")).toBeVisible();
  expect(credentials).toMatchObject([
    { case: "lark", value: { region: 1, appId: "cli_sample", appSecret: "fixture" } },
  ]);
  expect(await button("Finish later")).toBeEnabled();
});

test("a refused credential and an unreachable Lark say different things and keep both values", async () => {
  const { user, refuse, setOffline, onTryAgain } = open();
  await fill(user);
  const kept = () => {
    expect(screen.getByLabelText("App ID")).toHaveValue("cli_sample");
    expect(screen.getByLabelText("App Secret")).toHaveValue("fixture");
  };
  const refused =
    "Lark refused this App ID and App Secret. Copy both again from Credentials & Basic Info.";
  refuse(StatusCode.INVALID_ARGUMENT);
  await user.click(await button("Connect"));
  expect(await screen.findByText(refused)).toBeVisible();
  expect(screen.getByLabelText("App Secret")).toBeInvalid();
  kept();
  for (const [status, said] of [
    [StatusCode.UNAVAILABLE, /MacBook Pro could not reach Lark/u],
    [StatusCode.PERMISSION_DENIED, /Check in its console that it is turned on/u],
    [StatusCode.ALREADY_EXISTS, /Another Bot on MacBook Pro uses this app already/u],
  ] as const) {
    refuse(status);
    await user.click(await button("Connect"));
    expect(await screen.findByRole("alert")).toHaveTextContent(said);
    expect(screen.queryByText(refused)).toBeNull();
    kept();
  }
  setOffline(true);
  expect(screen.getByRole("alert")).toHaveTextContent("Wake MacBook Pro");
  await user.click(await button("Try again"));
  expect(onTryAgain).toHaveBeenCalledOnce();
  setOffline(false);
  kept();
  refuse();
  await user.click(await button("Connect"));
  expect(await screen.findByText("Publish a version")).toBeVisible();
});

test("without a word from Lark nothing is ticked, and Continue is open", async () => {
  const { user } = open(
    account(ChatAccountStatus.SETUP_UNFINISHED),
    account(ChatAccountStatus.SETUP_UNFINISHED, {}),
  );
  await user.click(await button("Continue setup"));
  expect(await screen.findByText(/cannot read this app yet, so nothing is ticked/u)).toBeVisible();
  expect(screen.queryByRole("img", { name: "Checked" })).toBeNull();
  expect(screen.getAllByRole("img", { name: "Sigo cannot check this" })).toHaveLength(5);
  await user.click(await button("Continue"));
  expect(screen.getByText("not all checked")).toBeVisible();
  await user.click(await button("Show Finish in Lark"));
  expect(screen.getByText("Publish a version")).toBeVisible();
});

test("with the imported permissions alone only those are ticked", async () => {
  const setup = { permissions: { missing: [] } };
  const { user } = open(account(ChatAccountStatus.NOT_PAIRED, setup));
  expect(await screen.findByText(/Until then it answers nobody/u)).toBeVisible();
  await user.click(await button("Show code"));
  await user.click(await button("Show Finish in Lark"));
  expect(task("Import the permissions").mark).toBe("Checked");
  for (const name of [
    "Receive events through persistent connection",
    "Add three events",
    "Receive callbacks through persistent connection",
    "Publish a version",
  ])
    expect(task(name).mark).toBe("Sigo cannot check this");
  expect(screen.getByText(/can read only the permissions of this app/u)).toBeVisible();
});

test("a missing event is named alone, with its page and a new version", async () => {
  const setup = { permissions: { missing: [] }, version: published([EVENTS[1] ?? ""]) };
  const { user, become } = open(account(ChatAccountStatus.SETUP_UNFINISHED, setup));
  expect(
    await screen.findByText("Next in Lark: add the missing event and publish a new version."),
  ).toBeVisible();
  await user.click(await button("Continue setup"));
  const missing = task("Add the missing event");
  expect(missing.mark).toBe("Not done yet");
  expect(missing.row).toHaveTextContent("Then publish a new version.");
  expect(within(missing.row).getAllByRole("button")).toHaveLength(1);
  expect(within(missing.row).getByRole("link")).toHaveAttribute(
    "href",
    `${CONSOLE}/event?tab=event`,
  );
  await user.click(within(missing.row).getByRole("button"));
  expect(await navigator.clipboard.readText()).toBe(EVENTS[1]);
  expect(await button("Continue")).toBeEnabled();

  await become(
    account(ChatAccountStatus.NOT_PAIRED, { permissions: { missing: [] }, version: published() }),
  );
  expect(await screen.findByText("All three are in version 1.0.0.")).toBeVisible();
  expect(screen.getAllByRole("img", { name: "Checked" })).toHaveLength(3);
});

test("a version that waits can be left, and the row says who is next", async () => {
  const waiting = { state: LarkVersionState.WAITING, name: "1.0.0", missingEvents: [] };
  const all = { permissions: { missing: EVENTS } };
  const { user, become } = open(account(ChatAccountStatus.SETUP_UNFINISHED, all));
  await user.click(await button("Continue setup"));
  await become(account(ChatAccountStatus.WAITING_FOR_APPROVAL, { ...all, version: waiting }));
  expect(
    await screen.findByText(/Version 1\.0\.0 waits for your Lark administrator/u),
  ).toBeVisible();
  expect(await button("Continue")).toBeEnabled();
  await user.click(await button("Finish later"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Waiting for approval")).toBeVisible();
  expect(screen.getByRole("link", { name: "Show in Lark" })).toHaveAttribute(
    "href",
    `${CONSOLE}/version`,
  );
  await become(
    account(ChatAccountStatus.NOT_PAIRED, { permissions: { missing: [] }, version: published() }),
  );
  expect(await button("Show code")).toBeVisible();
});

test("an account that is gone or paired elsewhere closes the setup", async () => {
  const { user, become } = open(account(ChatAccountStatus.SETUP_UNFINISHED));
  await user.click(await button("Continue setup"));
  await become(account(ChatAccountStatus.CONNECTED));
  expect(
    await screen.findByText(
      "Paired. Send Iris a message in Lark. To use it in a group, add it there.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a rejected App Secret is replaced for the same app", async () => {
  const { user, credentials, refuse } = open(account(ChatAccountStatus.CREDENTIAL_REJECTED));
  expect(await screen.findByText("App Secret rejected")).toBeVisible();
  await user.click(await button("Enter App Secret"));
  await user.type(screen.getByLabelText("App Secret"), "fixture");
  refuse(StatusCode.INVALID_ARGUMENT);
  await user.click(await button("Connect"));
  expect(
    await screen.findByText(/App Secret of Iris for Payments, not of another app/u),
  ).toBeVisible();
  refuse();
  await user.click(await button("Connect"));
  expect(await screen.findByText("Not finished")).toBeVisible();
  expect(credentials).toHaveLength(2);
  expect(credentials[1]).toMatchObject({ value: { appId: "cli_sample", appSecret: "fixture" } });
});

test("another app than the connected one is refused by name of the reason", async () => {
  const { user, refuse } = open();
  await fill(user);
  refuse(StatusCode.ALREADY_EXISTS, "account_mismatch");
  await user.click(await button("Connect"));
  expect(await screen.findByText(/Iris is connected to another app already/u)).toBeVisible();
  refuse(StatusCode.ALREADY_EXISTS);
  await user.click(await button("Connect"));
  expect(await screen.findByText(/Another Bot on MacBook Pro uses this app/u)).toBeVisible();
});

test("a secret, an app that is off and a slow connection each name their own next step", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { become } = open(account(ChatAccountStatus.CREDENTIAL_NEEDED));
  expect(await screen.findByText("App Secret needed")).toBeVisible();
  expect(await button("Enter App Secret")).toBeEnabled();
  await act(() => become(account(ChatAccountStatus.TURNED_OFF)));
  expect(await screen.findByText("Turned off in Lark")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Enter App Secret" })).toBeNull();
  expect(screen.getByRole("link", { name: "Show in Lark" })).toHaveAttribute(
    "href",
    `${CONSOLE}/baseinfo`,
  );
  await act(() => become(account(ChatAccountStatus.CONNECTING)));
  expect(await screen.findByText(/will reconnect to Lark automatically/u)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.getByText(/Check the connection on MacBook Pro/u)).toBeVisible();
});

test("the code is copied with the chat that opens, and the QR code opens the same chat", async () => {
  const { user, become } = open(account(ChatAccountStatus.NOT_PAIRED));
  await user.click(await button("Show code"));
  expect(await screen.findByText("482 719")).toBeVisible();
  expect(screen.getByText(/Whoever sends it first becomes its owner there/u)).toBeVisible();
  expect(screen.getByText("Waiting for your code")).toBeVisible();
  expect(screen.getByRole("img", { name: "QR code that opens the chat in Lark" })).toBeVisible();
  await user.click(await button("Copy the code"));
  await button("Copied the code");
  expect(await navigator.clipboard.readText()).toBe("482719");

  await navigator.clipboard.writeText("");
  const chat = screen.getByRole("link", { name: "Open in Lark" });
  expect(chat).toHaveAttribute("href", CHAT);
  expect(chat).toHaveAttribute("target", "_blank");
  const opened = vi.fn((event: Event) => event.preventDefault());
  chat.addEventListener("click", opened);
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  expect(opened).toHaveBeenCalledOnce();
  expect(await navigator.clipboard.readText()).toBe("482719");

  await become(account(ChatAccountStatus.CONNECTED));
  expect(await screen.findByText(/^Paired\. Send Iris a message in Lark/u)).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a code that expires is replaced in its place, also after the computer was away", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { lose } = open(account(ChatAccountStatus.NOT_PAIRED));
  await user.click(await button("Show code"));
  expect(await screen.findByText("482 719")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(599_000));
  expect(screen.getByText("482 719")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(await screen.findByText("000 123")).toBeVisible();
  expect(screen.queryByText("482 719")).toBeNull();

  lose(true);
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(screen.getByRole("alert")).toHaveTextContent("Could not get a code from MacBook Pro");
  expect(screen.queryByText("000 123")).toBeNull();
  expect(screen.getByRole("button", { name: "Open in Lark" })).toBeDisabled();
  lose(false);
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  expect(await screen.findByText("777 777")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an account that can no longer be paired leaves the code for its next step", async () => {
  const { user, become } = open(account(ChatAccountStatus.NOT_PAIRED));
  await user.click(await button("Show code"));
  await screen.findByText("482 719");
  await become(account(ChatAccountStatus.CREDENTIAL_REJECTED));
  expect(await button("Enter App Secret")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});
