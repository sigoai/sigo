import { ChatAccountStatus, GroupAccess } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, test, vi } from "vitest";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn() },
  Platform: { OS: "ios" },
  StyleSheet: { hairlineWidth: 0.5 },
}));
vi.mock("expo-clipboard", () => ({ getStringAsync: async () => "fixture" }));
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../ui/index.ts", async () => ({
  ...(await import("../ui/patterns/settings-group/SettingsGroup.tsx")),
  ...(await import("../ui/patterns/settings-row/SettingsRow.tsx")),
  Button: "Button",
  Icon: "Icon",
  QrCard: "QrCard",
  SheetScrollView: "SheetScrollView",
}));
vi.mock("../app-signals.ts", () => ({ useNetworkReconnect: () => ({ online: true }) }));
const relay = vi.hoisted(() => ({ rpc: undefined as unknown }));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({ id: "env", rpc: relay.rpc }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));

const { ChatAppsPage } = await import("./chat-apps-page.tsx");

test("the page pairs Telegram with the Bot using the link displayed on the phone", async () => {
  const cache = createTestQueryClient();
  const root = createRoot({ textComponentTypes: ["Text", "Button"] });
  const link = "https://t.me/iris_example_bot?start=code";
  const account = {
    id: "account",
    botId: "bot",
    name: "Iris for Payments",
    app: { case: "telegram", value: { username: "iris_example_bot" } },
    status: ChatAccountStatus.NOT_PAIRED,
    groups: [{ id: "group", name: "Payments", access: 1, changeModel: false }],
  };
  let current: (Omit<typeof account, "status"> & { status: ChatAccountStatus }) | undefined;
  let failRefresh = false;
  const writes: unknown[] = [];
  relay.rpc = createFakeRpcClient(({ method, input }) => {
    switch (method) {
      case "ListChatAccounts":
        if (failRefresh) throw new Error("no reply");
        return { accounts: current ? [current] : [] };
      case "UpdateAllowedGroup": {
        const group = current?.groups.find(({ id }) => id === input.groupId);
        if (!current || !group || input.accountId !== current.id) throw new Error("Unknown group");
        writes.push(input.change);
        const change = input.change;
        if (!change || typeof change !== "object" || !("case" in change))
          throw new Error("Unknown change");
        if (change.case === "remove") {
          current = { ...current, groups: [] };
          return {};
        }
        if (change.case !== "access" || !("value" in change) || typeof change.value !== "number")
          throw new Error("Unknown permission");
        current = { ...current, groups: [{ ...group, access: change.value }] };
        failRefresh = true;
        return {};
      }
      case "ConnectChatAccount":
        current = account;
        return { account };
      case "GetPairingLink":
        return { url: link, expiresAtMs: Date.now() + 600_000 };
    }
    throw new Error(method);
  });
  const node = (id: string) => root.container.queryAll((n) => n.props.testID === id)[0];
  const press = async (id: string) => {
    const button = node(id);
    expect(button?.props.disabled).not.toBe(true);
    await act(async () => button?.props.onPress());
  };
  const see = (text: string) =>
    vi.waitFor(async () => {
      await act(async () => undefined);
      expect(root.container.queryAll((n) => n.props.children === text)).not.toHaveLength(0);
    });
  try {
    await act(async () =>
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
            onTryAgain={vi.fn()}
            outsideConversations={0}
            onOpenOutside={vi.fn()}
            onOpenModel={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    await see("Add chat app");
    await press("chat-apps-add");
    await see("Lark");
    await press("chat-apps-choose-telegram");
    await see(
      "Telegram keeps your messages, even after you remove it from Sigo. They are not end-to-end encrypted.",
    );
    expect(node("chat-apps-token")?.props.secureTextEntry).toBe(true);
    await press("chat-apps-token-paste");
    await press("chat-apps-confirm");
    await see("Pair with Iris for Payments");
    expect(node("chat-apps-qr")?.props.value).toBe(link);
    await press("chat-apps-confirm");
    await see("Waiting for Telegram");
    current = { ...account, status: ChatAccountStatus.CONNECTED };
    await act(async () => cache.refetchQueries());
    await see("Paired. Send Iris a message in Telegram.");
    await see("Connected");
    await see("Allowed groups");
    await act(async () =>
      root.container
        .queryAll((n) => n.props.accessibilityLabel === "Payments access, Answer only")[0]
        ?.props.onPress(),
    );
    await see("Can read");
    await act(async () =>
      root.container.queryAll((n) => n.props.accessibilityRole === "radio")[1]?.props.onPress(),
    );
    await see("Allow reads");
    await press("chat-apps-confirm");
    await see("Could not read Chat apps");
    await see("Can read");
    const readButton = () =>
      root.container.queryAll((n) => n.props.accessibilityLabel === "Payments access, Can read")[0];
    expect(readButton()?.props.disabled).toBe(true);
    failRefresh = false;
    await act(async () => cache.refetchQueries());
    await see("Connected");
    expect(readButton()?.props.disabled).toBe(false);
    await act(async () => readButton()?.props.onPress());
    await see("Remove group...");
    await act(async () =>
      root.container.queryAll((n) => n.props.children === "Remove group...")[0]?.props.onPress(),
    );
    await see("Remove Payments?");
    await press("chat-apps-confirm");
    expect(readButton()).toBeUndefined();
    await see("Remove Telegram...");
    await press("chat-apps-remove-telegram");
    await see("Remove Telegram?");
    expect(writes).toEqual([
      { case: "access", value: GroupAccess.READ },
      { case: "remove", value: true },
    ]);
  } finally {
    await act(async () => root.unmount());
    cache.clear();
  }
});

test.each([
  {
    permission: "im:message.group_msg",
    text: "Every message to Iris needs a mention, also in a thread it is in. To go on there without one, Lark has to allow im:message.group_msg.",
    query: "im%3Amessage.group_msg",
  },
  {
    permission: "im:resource",
    text: "Iris does not get the pictures and files you send. To read them, Lark has to allow im:resource.",
    query: "im%3Aresource",
  },
])(
  "without $permission the account says what is different",
  async ({ permission, text, query }) => {
    const { Linking } = await import("react-native");
    const cache = createTestQueryClient();
    const root = createRoot({ textComponentTypes: ["Text", "Button"] });
    let missing = [permission];
    const account = () => ({
      id: "lark",
      botId: "bot",
      name: "Iris for Payments",
      app: {
        case: "lark",
        value: { region: 1, appId: "cli_sample", setup: { permissions: { missing } } },
      },
      status: ChatAccountStatus.CONNECTED,
      groups: [{ id: "group", name: "Payments team", access: 1, changeModel: false }],
    });
    relay.rpc = createFakeRpcClient(({ method }) => {
      if (method === "ListChatAccounts") return { accounts: [account()] };
      if (method === "CheckLarkSetup") return { account: account() };
      throw new Error(method);
    });
    const shown = () => root.container.queryAll((n) => n.props.children === text).length > 0;
    try {
      await act(async () =>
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
              onTryAgain={vi.fn()}
              outsideConversations={0}
              onOpenOutside={vi.fn()}
              onOpenModel={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await vi.waitFor(async () => {
        await act(async () => undefined);
        expect(shown()).toBe(true);
      });
      const link = root.container.queryAll(
        (n) => n.props.accessibilityLabel === "Allow in Lark",
      )[0];
      expect(link?.props.accessibilityRole).toBe("link");
      await act(async () => link?.props.onPress());
      expect(Linking.openURL).toHaveBeenCalledWith(
        `https://open.larksuite.com/app/cli_sample/auth?q=${query}&op_from=openapi&token_type=tenant`,
      );
      missing = [];
      await act(async () => cache.refetchQueries());
      await vi.waitFor(async () => {
        await act(async () => undefined);
        expect(shown()).toBe(false);
      });
    } finally {
      await act(async () => root.unmount());
      cache.clear();
    }
  },
);
