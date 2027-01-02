import { act } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { nativeHeaderConfig } from "./page-header/native-header-config.tsx";
import type { PageHeaderItem } from "./page-header/page-header.ts";
import { TerminalToolsMenu, useTerminalTools } from "./terminal-tools-menu.tsx";
import { nativeSheetFake } from "./test/trueSheetFake.ts";
import { SheetPresenceProvider } from "./ui/infra/sheet-presence/SheetPresenceProvider.tsx";

const { writeClipboard, announce, platform, openChanges, openPanes, openSettings } = vi.hoisted(
  () => ({
    writeClipboard: vi.fn<(value: string) => Promise<boolean>>(),
    announce: vi.fn<(message: string) => void>(),
    platform: { OS: "android" },
    openChanges: vi.fn(),
    openPanes: vi.fn(),
    openSettings: vi.fn(),
  }),
);

vi.mock("expo-clipboard", () => ({ setStringAsync: writeClipboard }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: announce },
  Platform: platform,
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
  Segmented: "Segmented",
  Tag: "Tag",
}));

const href = "sigo://workbench/computers/env/terminals/core/t2";
function TerminalMenu({ capture }: { capture: (item: PageHeaderItem) => void }) {
  const tools = useTerminalTools({
    href,
    terminalId: "vps/t2",
    viewSwitch: { current: "terminal", onSelect: () => undefined },
    destinations: {
      changes: { count: 4, open: openChanges },
      settings: { summary: "Opus 5.6 \u00b7 High", open: openSettings },
      panes: { count: 3, open: openPanes },
    },
  });
  capture(tools.barItem);
  return (
    <>
      <TerminalToolsMenu tools={tools} />
      {tools.sheet}
    </>
  );
}

function renderMenu() {
  let headerItem: PageHeaderItem | undefined;
  const renderer = createRoot({ textComponentTypes: ["Text", "Tag"] });
  act(() =>
    renderer.render(
      <SheetPresenceProvider>
        <TerminalMenu
          capture={(item) => {
            headerItem = item;
          }}
        />
      </SheetPresenceProvider>,
    ),
  );

  return {
    ...renderer,
    get headerItem() {
      return headerItem;
    },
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
  platform.OS = "android";
  writeClipboard.mockReset();
  announce.mockReset();
});

describe("Terminal More copy actions", () => {
  it("copies the remote ID and terminal link separately and announces success", async () => {
    writeClipboard.mockResolvedValue(true);
    const menu = renderMenu();

    expect(await menu.select("copy-id")).toBe("Copy ID for an agent, vps/t2");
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

  it("keeps iOS destinations alongside the native clipboard group", async () => {
    platform.OS = "ios";
    writeClipboard.mockResolvedValue(true);
    const menu = renderMenu();
    if (!menu.headerItem) throw new Error("Missing terminal More item");
    const config = nativeHeaderConfig(
      { title: "Terminal", right: [menu.headerItem] },
      {
        platform: "ios",
        liquidGlass: true,
        colors: {
          fg: "",
          statusDone: "",
          statusAttention: "#D92D20",
          accent: "",
          surfaceCanvas: "",
          surfaceCard: "",
          surfaceGrouped: "",
          surfaceTerminal: "",
        },
      },
    );
    const more = config.headerRightBarButtonItems?.[0];
    if (more?.type !== "menu") throw new Error("Missing native terminal menu");
    const [view, changes, settings, panes, clipboard] = more.menu.items;
    expect(view).toMatchObject({
      type: "submenu",
      items: [
        { title: "Terminal", state: "on" },
        { title: "Chat", state: "off" },
      ],
    });
    expect(changes).toMatchObject({ type: "action", title: "Changes", subtitle: "4 files" });
    expect(settings).toMatchObject({
      type: "action",
      title: "Model and limits",
      subtitle: "Opus 5.6 \u00b7 High",
    });
    expect(panes).toMatchObject({ type: "action", title: "Other terminals", subtitle: "3" });
    expect(clipboard).toMatchObject({
      type: "submenu",
      displayInline: true,
      items: [{ title: "Copy link" }, { title: "Copy ID for an agent", subtitle: "vps/t2" }],
    });
    if (
      changes?.type !== "action" ||
      settings?.type !== "action" ||
      panes?.type !== "action" ||
      clipboard?.type !== "submenu"
    )
      throw new Error("Missing destination or clipboard group");
    changes.onPress();
    settings.onPress();
    panes.onPress();
    expect(openSettings).toHaveBeenCalledOnce();
    expect(openChanges).toHaveBeenCalledOnce();
    expect(openPanes).toHaveBeenCalledOnce();
    const copyID = clipboard.items[1];
    if (copyID?.type !== "action") throw new Error("Missing Copy terminal ID");
    await act(async () => copyID.onPress());
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith("vps/t2");
    expect(announce).toHaveBeenLastCalledWith("Terminal ID copied");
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
