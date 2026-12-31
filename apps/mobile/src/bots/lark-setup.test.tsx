import {
  ChatAccountStatus,
  DaemonRpcError,
  LarkVersionState,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const phone = vi.hoisted(() => ({
  clipboard: "",
  copies: true,
  opened: [] as string[],
  alert: vi.fn(),
  online: true,
  rpc: undefined as unknown,
}));

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  Alert: { alert: phone.alert },
  Linking: {
    openURL: async (url: string) => {
      phone.opened.push(url);
    },
  },
  Platform: { OS: "ios" },
  StyleSheet: { hairlineWidth: 0.5 },
}));
vi.mock("expo-clipboard", () => ({
  getStringAsync: async () => phone.clipboard,
  setStringAsync: async (value: string) => {
    if (!phone.copies) throw new Error("no clipboard");
    phone.clipboard = value;
    return true;
  },
}));
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../ui/index.ts", async () => ({
  ...(await import("../ui/patterns/settings-group/SettingsGroup.tsx")),
  ...(await import("../ui/patterns/settings-row/SettingsRow.tsx")),
  ...(await import("../ui/infra/use-copy/useCopy.ts")),
  BottomActionBar: "BottomActionBar",
  Button: "Button",
  Icon: "Icon",
  QrCard: "QrCard",
  SheetFooter: "SheetFooter",
  SheetScrollView: "SheetScrollView",
  useExpandSheet: () => undefined,
}));
vi.mock("../app-signals.ts", () => ({ useNetworkReconnect: () => ({ online: phone.online }) }));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({ id: "env", rpc: phone.rpc }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));

const { ChatAppsPage } = await import("./chat-apps-page.tsx");

const EVENTS = [
  "im.message.receive_v1",
  "im.chat.member.bot.added_v1",
  "im.chat.member.bot.deleted_v1",
];
const CHAT = "https://applink.larksuite.com/client/bot/open?appId=cli_sample";
const APP_PAGE = "https://open.larksuite.com/app/cli_sample";
const EASIER = "Lark's console is easier on a computer. You can do this in Sigo there.";

interface Setup {
  permissions?: { missing: string[] };
  version?: { state: LarkVersionState; name: string; missingEvents: string[] };
}

function lark(status: ChatAccountStatus, setup?: Setup) {
  return {
    id: "lark-account",
    botId: "bot",
    name: "Iris for Payments",
    app: { case: "lark", value: { region: 1, appId: "cli_sample", ...(setup && { setup }) } },
    status,
    groups: [],
  };
}

const version = (state: LarkVersionState, missingEvents: string[] = []) => ({
  state,
  name: "1.0.0",
  missingEvents,
});

let close: (() => Promise<void>) | undefined;

beforeEach(() => {
  phone.clipboard = "";
  phone.copies = true;
  phone.opened = [];
  phone.online = true;
  phone.alert.mockClear();
});

afterEach(async () => {
  await close?.();
  close = undefined;
});

async function open(first?: ReturnType<typeof lark>) {
  let current = first;
  let refusal: StatusCode | undefined;
  const credentials: unknown[] = [];
  const codes = ["482719", "000123"];
  phone.rpc = createFakeRpcClient(({ method, input }) => {
    switch (method) {
      case "ListChatAccounts":
        return { accounts: current ? [current] : [] };
      case "ConnectChatAccount":
        credentials.push(input.credential);
        if (refusal !== undefined) throw new DaemonRpcError(refusal, "", "no");
        current = lark(ChatAccountStatus.SETUP_UNFINISHED);
        return { account: current };
      case "CheckLarkSetup":
        return { account: current };
      case "GetPairingLink":
        return { url: CHAT, code: codes.shift(), expiresAtMs: Date.now() + 600_000 };
    }
    throw new Error(method);
  });
  const cache = createTestQueryClient();
  const root = createRoot({ textComponentTypes: ["Text", "Button"] });
  const onTryAgain = vi.fn();
  const draw = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={cache}>
          <ChatAppsPage
            place={{
              service: new URL("https://relay.example"),
              environmentId: "env",
              computerName: "MacBook Pro",
              online: true,
            }}
            bot={{ id: "bot", name: "Iris" }}
            onTryAgain={onTryAgain}
            outsideConversations={0}
            onOpenOutside={vi.fn()}
            onOpenModel={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
  await draw();
  close = async () => {
    await act(async () => root.unmount());
    cache.clear();
  };
  const all = () => root.container.queryAll(() => true);
  const words = () => JSON.stringify(root.container.toJSON());
  /** What a screen reader calls it: its label, or the first words in it. */
  const named = (name: string) =>
    all().find((node) => {
      if (typeof node.props.onPress !== "function") return false;
      const text = node.queryAll(({ type }) => type === "Text")[0];
      return (
        (node.props.accessibilityLabel ?? text?.props.children ?? node.props.children) === name
      );
    });
  const field = (name: string) =>
    root.container.queryAll(
      ({ type, props }) => type === "TextInput" && props.accessibilityLabel === name,
    )[0];
  return {
    credentials,
    cache,
    onTryAgain,
    words,
    named,
    field,
    all,
    see: (text: string) =>
      vi.waitFor(async () => {
        await act(async () => undefined);
        expect(words()).toContain(text);
      }),
    press: async (name: string) => {
      const target = named(name);
      if (!target) throw new Error(`Nothing to press is named ${name}`);
      expect(target.props.disabled).not.toBe(true);
      await act(async () => target.props.onPress());
    },
    type: (name: string, value: string) => act(async () => field(name)?.props.onChangeText(value)),
    refuse: (status?: StatusCode) => {
      refusal = status;
    },
    become: async (next: ReturnType<typeof lark>) => {
      current = next;
      await act(async () => cache.refetchQueries());
    },
    setOnline: async (online: boolean) => {
      phone.online = online;
      await draw();
    },
  };
}

async function toConnect() {
  const page = await open();
  await page.see("Add chat app");
  await page.press("Add chat app");
  await page.see("Feishu is not supported yet");
  await page.press("Lark");
  return page;
}

test("the owner goes from the choice to a paired account on the phone", async () => {
  const page = await toConnect();
  await page.see("Connect Iris to Lark");
  await page.see(EASIER);
  // What the owner accepts stands before the button.
  const words = page.words();
  expect(words.indexOf("Use this app for Iris only")).toBeGreaterThan(0);
  expect(words.indexOf("Use this app for Iris only")).toBeLessThan(
    words.indexOf('"lark-setup-filled"'),
  );
  expect(page.named("Connect")?.props.disabled).toBe(true);

  await page.press("Open Lark Developer Console");
  expect(phone.opened).toEqual(["https://open.larksuite.com/app"]);
  await page.press("Copy permissions");
  expect(JSON.parse(phone.clipboard).scopes.tenant).toContain("im:message.group_msg");
  await page.see("Copied");

  phone.clipboard = " cli_sample ";
  await page.press("Paste App ID");
  phone.clipboard = "fixture";
  await page.press("Paste App Secret");
  expect(page.field("App Secret")?.props).toMatchObject({
    secureTextEntry: true,
    autoComplete: "off",
  });
  await page.press("Connect");
  expect(page.credentials).toMatchObject([
    { case: "lark", value: { appId: "cli_sample", appSecret: "fixture" } },
  ]);

  await page.see("Receive events through persistent connection");
  await page.see(EASIER);
  await page.press("Open in Lark: Publish a version");
  expect(phone.opened.at(-1)).toBe(`${APP_PAGE}/version`);
  await page.press("Copy im.chat.member.bot.added_v1");
  expect(phone.clipboard).toBe("im.chat.member.bot.added_v1");

  await page.press("Continue");
  await page.see("482 719");
  await page.see("Scan with another phone to open the chat with Iris there.");
  expect(page.words()).not.toContain(EASIER);
  await page.press("Open in Lark");
  expect(phone.clipboard).toBe("482719");
  expect(phone.opened.at(-1)).toBe(CHAT);

  await page.become(lark(ChatAccountStatus.CONNECTED));
  await page.see("Paired. Send Iris a message in Lark. To use it in a group, add it there.");
  await page.see("Add Telegram");
});

// It closes when the step is drawn with the accounts from before the write, as it would be with the
// accounts read in one component and the page's state held in another.
test("the setup stays open after Connect and when the accounts are read again", async () => {
  const page = await toConnect();
  await page.type("App ID", "cli_sample");
  await page.type("App Secret", "fixture");
  await page.press("Connect");
  await page.see("Finish later");
  await page.become(lark(ChatAccountStatus.SETUP_UNFINISHED));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(page.words()).toContain("Receive events through persistent connection");
  expect(page.words()).not.toContain("Continue setup");
});

test("what was filled in is there after a refusal and a lost connection, and is kept nowhere else", async () => {
  const page = await toConnect();
  await page.type("App ID", "cli_sample");
  await page.type("App Secret", "fixture-secret");
  page.refuse(StatusCode.INVALID_ARGUMENT);
  await page.press("Connect");
  await page.see("Lark refused this App ID and App Secret.");
  page.refuse(StatusCode.UNAVAILABLE);
  await page.press("Connect");
  await page.see("MacBook Pro could not reach Lark. Check its connection, then connect again.");

  await page.setOnline(false);
  await page.see("Wake MacBook Pro or turn it on, then try again.");
  await page.press("Try again");
  expect(page.onTryAgain).toHaveBeenCalledOnce();
  await page.setOnline(true);
  expect(page.field("App ID")?.props.value).toBe("cli_sample");
  expect(page.field("App Secret")?.props.value).toBe("fixture-secret");

  const kept = page.cache
    .getQueryCache()
    .getAll()
    .map(({ queryKey, state }) => [queryKey, state.data]);
  expect(JSON.stringify(kept)).not.toContain("fixture-secret");
  await page.press("Cancel");
  await page.press("Add chat app");
  await page.press("Lark");
  expect(page.field("App Secret")?.props.value).toBe("");
});

test("the code that was copied still counts after a short loss of connection", async () => {
  const page = await open(lark(ChatAccountStatus.NOT_PAIRED));
  await page.see("Show code");
  await page.press("Show code");
  await page.see("482 719");
  await page.setOnline(false);
  await page.see("Computer offline");
  await page.setOnline(true);
  await page.see("482 719");
  await page.press("Show Finish in Lark");
  await page.see("Import the permissions");
  await page.press("Finish later");
  await page.see("Not paired yet");
  expect(page.words()).not.toContain("482 719");
});

test("the chat opens although the code could not be copied", async () => {
  const page = await open(lark(ChatAccountStatus.NOT_PAIRED));
  await page.see("Show code");
  await page.press("Show code");
  await page.see("482 719");
  phone.copies = false;
  await page.press("Open in Lark");
  expect(phone.alert).toHaveBeenCalledWith(
    "Could not copy the code",
    "Type it in Lark instead: 482719",
  );
  expect(phone.opened).toEqual([CHAT]);
});

test("each task says what Sigo read of it, and waiting for an administrator offers to leave", async () => {
  const page = await open(
    lark(ChatAccountStatus.SETUP_UNFINISHED, {
      permissions: { missing: [] },
      version: version(LarkVersionState.PUBLISHED, [EVENTS[1] ?? ""]),
    }),
  );
  await page.see("Continue setup");
  await page.press("Continue setup");
  await page.see("Checked: Import the permissions");
  await page.see("All 11 are granted.");
  await page.see("Not done yet: Add the missing event");
  await page.see("Then publish a new version.");
  await page.see("Sigo cannot check this: Receive events through persistent connection");
  expect(page.named("Continue")?.props.variant).toBe("primary");

  await page.become(
    lark(ChatAccountStatus.WAITING_FOR_APPROVAL, { version: version(LarkVersionState.WAITING) }),
  );
  await page.see("waits for your Lark administrator");
  expect(page.named("Finish later")?.props.variant).toBe("primary");
  expect(page.words()).not.toContain(EASIER);
});

test.each([
  [ChatAccountStatus.SETUP_UNFINISHED, "Not finished", "Continue setup", "Finish in Lark"],
  [ChatAccountStatus.NOT_PAIRED, "Not paired yet", "Show code", "Send this code to Iris in Lark"],
  [ChatAccountStatus.CREDENTIAL_NEEDED, "App Secret needed", "Enter App Secret", "You stay paired"],
  [
    ChatAccountStatus.CREDENTIAL_REJECTED,
    "App Secret rejected",
    "Enter App Secret",
    "Paste App Secret",
  ],
])("an account in state %s is named and leads on", async (status, name, label, next) => {
  const page = await open(lark(status));
  await page.see(name);
  expect(page.words()).not.toContain(next);
  await page.press(label);
  await page.see(next);
});

test.each([
  [ChatAccountStatus.WAITING_FOR_APPROVAL, "Waiting for approval", `${APP_PAGE}/version`],
  [ChatAccountStatus.TURNED_OFF, "Turned off in Lark", `${APP_PAGE}/baseinfo`],
])("an account in state %s leads to its page in Lark", async (status, name, url) => {
  const page = await open(lark(status));
  await page.see(name);
  expect(page.named("Show in Lark")?.props.accessibilityRole).toBe("link");
  await page.press("Show in Lark");
  expect(phone.opened).toEqual([url]);
});

test("Lark is removed by its name, and the page says what is left", async () => {
  const page = await open(lark(ChatAccountStatus.CONNECTING));
  await page.see("Iris will reconnect to Lark automatically.");
  await page.press("Remove Lark...");
  await page.see("The app stays in your Lark console.");
  expect(page.named("Remove")?.props.variant).toBe("destructive");
});
