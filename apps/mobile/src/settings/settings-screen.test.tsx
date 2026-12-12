import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const { handlers, platform } = vi.hoisted(() => ({
  handlers: [] as { handler: () => boolean; active: boolean }[],
  platform: { current: "ios" } as { current: "ios" | "android" },
}));

vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: vi.fn((_event: string, handler: () => boolean) => {
      const entry = { handler, active: true };
      handlers.push(entry);
      return {
        remove: () => {
          entry.active = false;
          handlers.splice(handlers.indexOf(entry), 1);
        },
      };
    }),
  },
  Modal: "Modal",
  Platform: { OS: "ios", Version: "26.0" },
  Pressable: "Pressable",
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1, absoluteFill: {} },
  Text: "Text",
  View: "View",
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }),
}));
vi.mock("../platform/theme/themeState.ts", () => ({
  useMobilePlatform: () => platform.current,
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fillRegular: "#000",
    fillSwitchThumb: "#fff",
    fg: "#000",
    accent: "#55f",
    accentDim: "#224",
    statusDone: "#0f0",
    labelOrange: "#f90",
    labelViolet: "#95f",
    fgSubtle: "#888",
    surfaceCanvas: "#fff",
    surfaceCard: "#f2f2f7",
  }),
}));
vi.mock("./notification-status.ts", () => ({
  useNotificationStatus: () => "Notifications enabled",
  openNotificationSettings: async () => undefined,
}));
vi.mock("./preferences.ts", () => ({
  usePreferences: () => ({ doneOnlyWhenAway: false }),
  setPreference: async () => undefined,
}));
vi.mock("./push-preference-sync.ts", () => ({
  flushPreferencePending: async () => undefined,
  markPreferencePending: async () => undefined,
}));
vi.mock("../push-notifications.ts", () => ({ syncPushPreference: async () => undefined }));
vi.mock("../account/service-choice.ts", () => ({ isOfficial: () => true }));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  SettingsGroup: "SettingsGroup",
  SettingsRow: "SettingsRow",
  Toggle: "Toggle",
}));

import { barItem, headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import {
  appearancePreferenceStore,
  terminalFontSizeStore,
  terminalSchemeStore,
} from "../storage/preferences-storage.ts";
import { SettingsScreen } from "./settings-screen.tsx";

function screen(onDone: () => void) {
  return (
    <SettingsScreen
      service={new URL("https://sigo.test")}
      account={{ name: "ziyi", email: "ziyi@example.test" }}
      computers={undefined}
      readAt={0}
      inboxes={[]}
      onDone={onDone}
      onOpenAccount={() => undefined}
      onOpenComputer={() => undefined}
    />
  );
}

afterEach(() => {
  handlers.length = 0;
  platform.current = "ios";
});

function render(onDone: () => void) {
  const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
  act(() => renderer.render(screen(onDone)));
  return renderer;
}

function modal(renderer: ReturnType<typeof createRoot>) {
  const node = renderer.container.queryAll(({ type }) => type === "Modal")[0];
  if (!node) throw new Error("Settings modal not rendered");
  return node;
}

describe("SettingsScreen sheet (decision 0126)", () => {
  it("presents as an iOS form sheet whose swipe-down dismissal closes Settings", () => {
    const onDone = vi.fn();
    const renderer = render(onDone);
    expect(modal(renderer).props.presentationStyle).toBe("formSheet");
    act(() => modal(renderer).props.onRequestClose());
    expect(onDone).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("declares a native large Settings title with a trailing Done bar item", () => {
    const onDone = vi.fn();
    const renderer = render(onDone);
    const header = stackItemHeader(renderer.container);
    expect(header).toMatchObject({ hidden: false, title: "Settings", largeTitle: true });
    const done = barItem(header, "Done");
    // iOS 26: the native plain glass capsule with the accent label (board IOSSettings).
    expect(done).toMatchObject({
      type: "button",
      title: "Done",
      variant: "plain",
      tintColor: "#55f",
    });
    expect(header.headerRightBarButtonItems).toHaveLength(1);
    if (done?.type !== "button") throw new Error("Done is not a button");
    act(() => done.onPress());
    expect(onDone).toHaveBeenCalledTimes(1);
    // No self-drawn Done bar or in-content title remains.
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "settings-done"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll(({ props }) => props.accessibilityRole === "header"),
    ).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("presents full screen on Android with Done in the top app bar", () => {
    platform.current = "android";
    const onDone = vi.fn();
    const renderer = render(onDone);
    expect(modal(renderer).props.presentationStyle).not.toBe("formSheet");
    const header = stackItemHeader(renderer.container);
    expect(header).toMatchObject({ hidden: false, title: "Settings" });
    const [right] = headerSubviews(header, "ScreenStackHeaderRightView");
    if (!right) throw new Error("Android Done not rendered");
    const bar = createRoot({ textComponentTypes: ["Text"] });
    act(() => bar.render((right.props as { children: ReactElement }).children));
    const done = bar.container.queryAll(({ props }) => props.testID === "settings-done")[0];
    expect(done?.props.accessibilityRole).toBe("button");
    act(() => done?.props.onPress());
    expect(onDone).toHaveBeenCalledTimes(1);
    act(() => bar.unmount());
    act(() => renderer.unmount());
  });
});

describe("SettingsScreen hardware back", () => {
  // Android delivers hardware back to the open Modal dialog's `onRequestClose` (ReactModalHostView), never to the
  // activity's JS BackHandler, so Settings closes before the shell can pop the stack without a handler of its own.
  it("closes Settings through the Modal's onRequestClose and leaves the shell's BackHandler alone", () => {
    platform.current = "android";
    const parentBack = vi.fn(() => true);
    const parent = { handler: parentBack, active: true };
    handlers.push(parent);
    const onDone = vi.fn();
    const renderer = render(onDone);
    expect(handlers).toEqual([parent]);

    act(() => modal(renderer).props.onRequestClose());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(parentBack).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

it("shows and updates Appearance, Terminal theme, and Font in Look", () => {
  appearancePreferenceStore.setState("system");
  terminalSchemeStore.setState("theme");
  terminalFontSizeStore.setState(26);
  const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
  act(() => renderer.render(screen(vi.fn())));

  const row = (label: string) =>
    renderer.container.queryAll(({ props }) => props.label === label)[0];

  expect(row("Appearance")?.props.menu.value).toBe("system");
  act(() => row("Appearance")?.props.menu.onSelect("light"));
  expect(row("Appearance")?.props.menu.value).toBe("light");
  expect(appearancePreferenceStore.getState()).toBe("light");

  expect(row("Terminal theme")?.props.menu.value).toBe("theme");
  act(() => row("Terminal theme")?.props.menu.onSelect("contrast"));
  expect(row("Terminal theme")?.props.menu.value).toBe("contrast");
  expect(terminalSchemeStore.getState()).toBe("contrast");

  expect(row("Font")?.props.menu.value).toBe("26");
  expect(row("Font")?.props.menu.displayValue).toBe("JetBrains Mono · 26 pt");
  expect(row("Font")?.props.menu.options).toContainEqual({ label: "26 pt", value: "26" });

  act(() => row("Font")?.props.menu.onSelect("16"));
  expect(row("Font")?.props.menu.value).toBe("16");
  expect(row("Font")?.props.menu.displayValue).toBe("JetBrains Mono · 16 pt");
  expect(terminalFontSizeStore.getState()).toBe(16);

  act(() => renderer.unmount());
  appearancePreferenceStore.clear();
  terminalSchemeStore.clear();
  terminalFontSizeStore.clear();
});
