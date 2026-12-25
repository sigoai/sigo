import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { shareMock, setStringAsyncMock, computersState } = vi.hoisted(() => {
  const computersState: {
    computers: { environments: unknown[] } | undefined;
    readAt: number;
    failed: boolean;
    retry: ReturnType<typeof vi.fn>;
  } = {
    computers: { environments: [] },
    readAt: 1_700_000_000_000,
    failed: false,
    retry: vi.fn(),
  };
  return {
    shareMock: vi.fn(),
    setStringAsyncMock: vi.fn(),
    computersState,
  };
});

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: vi.fn() },
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  Share: {
    share: shareMock,
    sharedAction: "sharedAction",
    dismissedAction: "dismissedAction",
  },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));

vi.mock("expo-clipboard", () => ({
  setStringAsync: setStringAsyncMock,
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#4F57D9",
    fg: "#000000",
    fgOnAccent: "#FFFFFF",
    fgSubtle: "#666666",
    fillRegular: "#E5E5EA",
    statusDone: "#248A3D",
  }),
}));

vi.mock("./use-computers.ts", () => ({
  useComputers: () => computersState,
  useAccountComputerCount: () => computersState.computers?.environments.length,
}));

vi.mock("./account-client.ts", () => ({
  AppleRevokeError: class AppleRevokeError extends Error {},
  StaleSessionError: class StaleSessionError extends Error {},
}));

vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { useCopy } = await import("../ui/infra/use-copy/useCopy.ts");
  return {
    Button: "Button",
    Callout: "Callout",
    FormScrollView: "FormScrollView",
    Icon: "Icon",
    IconHero: "IconHero",
    SettingsGroup: "SettingsGroup",
    SettingsRow: (props: Record<string, unknown>) =>
      createElement(
        "SettingsRow",
        props,
        props.leading as never,
        props.sub as never,
        props.control as never,
      ),
    SkeletonList: "SkeletonList",
    Spinner: "Spinner",
    useCopy,
  };
});

import { ComputersScreen } from "./account-screens.tsx";

const EXPECTED_DOWNLOAD_URL = "https://github.com/sigoai/sigo/releases/latest";

function render(node: ReactElement) {
  const renderer = createRoot({
    textComponentTypes: ["Text", "Button", "Callout", "IconHero", "SettingsRow"],
  });
  act(() => renderer.render(node));
  return renderer;
}

describe("ComputersScreen", () => {
  beforeEach(() => {
    shareMock.mockReset();
    setStringAsyncMock.mockReset();
    shareMock.mockResolvedValue({ action: "sharedAction" });
    setStringAsyncMock.mockResolvedValue(true);
    computersState.computers = { environments: [] };
    computersState.failed = false;
  });

  it("shows NoComputerGuide plus Account, Sign out, and Delete account sections when 0 computers exist", async () => {
    const onConfirmDevice = vi.fn();
    const onSignOut = vi.fn();
    const renderer = render(
      <ComputersScreen
        service={new URL("https://api.sigo.sh")}
        name="alex-chen"
        email="alex@example.com"
        onOpen={vi.fn()}
        onConfirmDevice={onConfirmDevice}
        onSignOut={onSignOut}
        onDelete={vi.fn().mockResolvedValue(undefined)}
        onExpired={vi.fn()}
      />,
    );

    const rows = renderer.container.queryAll((element) => element.type === "SettingsRow");
    expect(rows.map((row) => row.props.label)).toEqual([
      "Send the download link to your computer",
      "Server has no GUI",
      "Enter device code from computer",
      "alex-chen",
      "Sign out",
      "Delete account",
    ]);
    expect(rows[3]?.props.sub).toBe("alex@example.com · api.sigo.sh");

    const shareRow = renderer.container.queryAll(
      (element) => element.props.testID === "share-download-link",
    )[0];
    await act(async () => {
      await (shareRow?.props.onPress as () => Promise<void>)();
    });
    expect(shareMock).toHaveBeenCalledWith({
      url: EXPECTED_DOWNLOAD_URL,
      message: "Download Sigo Desktop",
    });

    const signOutRow = rows.find((row) => row.props.label === "Sign out");
    act(() => {
      (signOutRow?.props.onPress as () => void)();
    });
    expect(onSignOut).toHaveBeenCalledTimes(1);

    act(() => renderer.unmount());
  });

  it("shares the same universal desktop download URL on self-hosted Services", async () => {
    const renderer = render(
      <ComputersScreen
        service={new URL("https://sigo.internal.example")}
        name="alex-chen"
        email="alex@internal.example"
        onOpen={vi.fn()}
        onConfirmDevice={vi.fn()}
        onSignOut={vi.fn()}
        onDelete={vi.fn().mockResolvedValue(undefined)}
        onExpired={vi.fn()}
      />,
    );

    const rows = renderer.container.queryAll((element) => element.type === "SettingsRow");
    expect(rows.find((row) => row.props.label === "alex-chen")?.props.sub).toBe(
      "alex@internal.example · sigo.internal.example",
    );

    const shareRow = renderer.container.queryAll(
      (element) => element.props.testID === "share-download-link",
    )[0];
    await act(async () => {
      await (shareRow?.props.onPress as () => Promise<void>)();
    });
    expect(shareMock).toHaveBeenCalledWith({
      url: EXPECTED_DOWNLOAD_URL,
      message: "Download Sigo Desktop",
    });

    act(() => renderer.unmount());
  });
});
