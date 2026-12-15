import { act } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TerminalToolsMenu, useTerminalTools } from "./terminal-tools-menu.tsx";
import { nativeSheetFake } from "./test/trueSheetFake.ts";
import { SheetPresenceProvider } from "./ui/infra/sheet-presence/SheetPresenceProvider.tsx";

const { writeClipboard, announce } = vi.hoisted(() => ({
  writeClipboard: vi.fn<(value: string) => Promise<boolean>>(),
  announce: vi.fn<(message: string) => void>(),
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: writeClipboard }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: announce },
  Platform: { OS: "android" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: object) => styles },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 800, width: 390 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("./platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("./ui/index.ts", async () => ({
  ...(await import("./ui/infra/sheet/Sheet.tsx")),
  ...(await import("./ui/infra/sheet/useSheet.ts")),
  ...(await import("./ui/infra/use-copy/useCopy.ts")),
  ...(await import("./ui/patterns/choice-sheet/ChoiceSheet.tsx")),
  GlassIconButton: "GlassIconButton",
  Tag: "Tag",
}));

const href = "sigo://remote?terminal=t2";
function TerminalMenu() {
  const tools = useTerminalTools({
    address: "t2",
    coreId: "machine-2",
    href,
    terminalId: "vps/t2",
    folder: undefined,
    computer: undefined,
    canRead: false,
    canToggleHistory: false,
    historyOn: false,
    onReadScreen: () => undefined,
    onToggleHistory: () => undefined,
  });
  return (
    <>
      <TerminalToolsMenu tools={tools} />
      {tools.sheet}
    </>
  );
}

function renderMenu() {
  const renderer = createRoot({ textComponentTypes: ["Text", "Tag"] });
  act(() =>
    renderer.render(
      <SheetPresenceProvider>
        <TerminalMenu />
      </SheetPresenceProvider>,
    ),
  );

  return {
    ...renderer,
    async select(id: "copy-id" | "copy") {
      const more = renderer.container.queryAll(
        (el) => el.props.testID === "terminal-more-button",
      )[0]!;
      await act(async () => more.props.onPress());
      const row = renderer.container.queryAll(
        (el) => el.props.testID === `terminal-more-${id}`,
      )[0]!;
      await act(async () => row.props.onPress());
      await act(async () => Promise.resolve());
      return row.props.accessibilityLabel;
    },
  };
}

beforeEach(() => {
  nativeSheetFake.autoSettle = true;
  writeClipboard.mockReset();
  announce.mockReset();
});

describe("Terminal More copy actions", () => {
  it("copies the remote ID and terminal link separately and announces success", async () => {
    writeClipboard.mockResolvedValue(true);
    const menu = renderMenu();

    expect(await menu.select("copy-id")).toBe("Copy terminal ID, vps/t2");
    expect(writeClipboard).toHaveBeenNthCalledWith(1, "vps/t2");
    expect(announce).toHaveBeenLastCalledWith("Terminal ID copied");
    expect(menu.container.queryAll((el) => el.type === "Tag")[0]?.props.children).toBe(
      "Terminal ID copied",
    );

    await menu.select("copy");
    expect(writeClipboard).toHaveBeenNthCalledWith(2, href);
    expect(announce).toHaveBeenLastCalledWith("Terminal link copied");

    await act(async () => menu.unmount());
  });

  it("shows and announces the copy failure when the clipboard rejects", async () => {
    writeClipboard.mockRejectedValue(new Error("Clipboard unavailable"));
    const menu = renderMenu();

    await menu.select("copy-id");
    expect(announce).toHaveBeenCalledExactlyOnceWith("Could not copy terminal ID");
    expect(menu.container.queryAll((el) => el.type === "Tag")[0]?.props.children).toBe(
      "Could not copy terminal ID",
    );

    await act(async () => menu.unmount());
  });
});
