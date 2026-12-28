import { ChatAccountStatus } from "@sigo/daemon-protocol";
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
}));
vi.mock("expo-clipboard", () => ({ getStringAsync: async () => "fixture" }));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Icon: "Icon",
  QrCard: "QrCard",
  SheetScrollView: "SheetScrollView",
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));

const { ChatAppsPage } = await import("./chat-apps-sheet.tsx");

test("the sheet pairs Telegram with the Bot using the link displayed on the phone", async () => {
  const cache = createTestQueryClient();
  const root = createRoot({ textComponentTypes: ["Text", "Button"] });
  const link = "https://t.me/iris_example_bot?start=code";
  const account = {
    id: "account",
    botId: "bot",
    name: "Iris for Payments",
    username: "iris_example_bot",
    app: "telegram",
    status: ChatAccountStatus.NOT_PAIRED,
    groups: [{ id: "group", name: "Payments", access: 1, changeModel: false }],
  };
  let current: (Omit<typeof account, "status"> & { status: ChatAccountStatus }) | undefined;
  const rpc = createFakeRpcClient(({ method }) => {
    switch (method) {
      case "ListChatAccounts":
        return { accounts: current ? [current] : [] };
      case "UpdateAllowedGroup":
        current = { ...account, status: ChatAccountStatus.CONNECTED, groups: [] };
        return {};
      case "SubmitTelegramToken":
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
            environmentKey="env"
            rpc={rpc}
            bot={{ id: "bot", name: "Iris" }}
            computerName="MacBook Pro"
            offline={false}
            onTryAgain={vi.fn()}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    await see("Add chat app");
    await press("chat-apps-add");
    await press("chat-apps-confirm");
    await see(
      "Telegram keeps your messages, even after you remove it from Sigo. They are not end-to-end encrypted.",
    );
    expect(node("chat-apps-token")?.props.secureTextEntry).toBe(true);
    await press("chat-apps-paste");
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
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(root.container.queryAll((n) => n.props.children === "Payments")).toHaveLength(0);
    });
  } finally {
    await act(async () => root.unmount());
    cache.clear();
  }
});
