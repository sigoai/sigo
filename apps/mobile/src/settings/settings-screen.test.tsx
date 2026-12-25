import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const { handlers, platform } = vi.hoisted(() => ({
  handlers: [] as { handler: () => boolean; active: boolean }[],
  platform: { current: "ios" } as { current: "ios" | "android" },
}));

const system = vi.hoisted(() => ({
  alert: vi.fn(),
  openNotificationSettings: vi.fn(async () => undefined),
}));
vi.mock("react-native", () => ({
  Alert: { alert: system.alert },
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
    danger: "#f33",
    fgSubtle: "#888",
    surfaceCanvas: "#fff",
    surfaceCard: "#f2f2f7",
  }),
}));
vi.mock("./notification-status.ts", () => ({
  useNotificationStatus: () => "Notifications enabled",
  openNotificationSettings: system.openNotificationSettings,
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
vi.mock("../account/device-confirm.tsx", () => ({ DeviceConfirmScreen: "DeviceConfirmScreen" }));
vi.mock("../account/account-deletion.tsx", () => ({ DeleteAccountGroup: "DeleteAccountGroup" }));
vi.mock("./use-mobile-cloud-usage.ts", () => ({
  useMobileCloudUsage: () => ({
    usage: { plan: "free" },
    planLabel: "Free",
    isPending: false,
    isError: false,
    refetch: async () => undefined,
  }),
  formatPlanName: (plan: string | undefined) =>
    plan === "max" ? "Max" : plan === "pro" ? "Pro" : "Free",
}));
vi.mock("./models-screen.tsx", () => ({
  ModelsScreen: "ModelsScreen",
  useAccountModelsSummary: () => "Anthropic",
}));
const dictation = vi.hoisted(() => ({ available: true }));
vi.mock("../dictation/voice-dictation.ts", () => ({
  systemDictationAvailable: () => dictation.available,
}));
vi.mock("./paywall-screen.tsx", () => ({
  PaywallScreen: "PaywallScreen",
}));
vi.mock("./key-bar-settings-screen.tsx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./key-bar-settings-screen.tsx")>();
  return {
    ...actual,
    KeyBarSettingsScreen: "KeyBarSettingsScreen",
  };
});
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  SettingsGroup: "SettingsGroup",
  SettingsRow: "SettingsRow",
  TERMINAL_KEY_PAGES: [
    {
      id: "common",
      keys: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }, { id: "5" }, { id: "6" }],
    },
    {
      id: "control",
      keys: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }, { id: "5" }, { id: "6" }],
    },
    {
      id: "symbols",
      keys: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }, { id: "5" }, { id: "6" }],
    },
  ],
  Toggle: "Toggle",
}));

import { barItem, headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import {
  appearancePreferenceStore,
  dictationModeStore,
  lastSignInProviderStore,
  terminalFontSizeStore,
  terminalKeyBarPagesStore,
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

function modalScreen(renderer: ReturnType<typeof createRoot>) {
  const node = renderer.container.queryAll(
    ({ type, props }) => type === "ScreenStackItem" && props.screenId === "settings-modal",
  )[0];
  if (!node) throw new Error("Settings modal ScreenStackItem not rendered");
  return node;
}

function dispatchBack(): boolean {
  for (const entry of handlers.toReversed()) {
    if (entry.active && entry.handler()) return true;
  }
  return false;
}

describe("SettingsScreen sheet (decision 0126)", () => {
  it("presents as a native ScreenStack pageSheet (never inside RN Modal) whose swipe-down closes Settings", () => {
    const onDone = vi.fn();
    const renderer = render(onDone);
    expect(renderer.container.queryAll(({ type }) => type === "Modal")).toHaveLength(0);
    expect(modalScreen(renderer).props.stackPresentation).toBe("pageSheet");
    expect(modalScreen(renderer).props.gestureEnabled).toBe(true);
    act(() => modalScreen(renderer).props.onDismissed());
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
    expect(modalScreen(renderer).props.stackPresentation).toBe("fullScreenModal");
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
  // ScreenModal registers an Android BackHandler ahead of the underlying shell stack (LIFO), so hardware back
  // pops open Settings subpages first and closes Settings without letting the shell pop underneath.
  it("intercepts Android hardware back ahead of the shell's BackHandler", () => {
    platform.current = "android";
    const parentBack = vi.fn(() => true);
    const parent = { handler: parentBack, active: true };
    handlers.push(parent);
    const onDone = vi.fn();
    const renderer = render(onDone);

    let handled = false;
    act(() => {
      handled = dispatchBack();
    });
    expect(handled).toBe(true);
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

it("displays Account sign-in provider, Plan, Models, Key bar, and Dictation and pushes subpages", () => {
  lastSignInProviderStore.setState({ "https://sigo.test": "github" });
  terminalKeyBarPagesStore.setState(["common", "control", "symbols"]);
  dictationModeStore.setState("on_device");
  const onDone = vi.fn();
  const renderer = render(onDone);

  const row = (label: string) =>
    renderer.container.queryAll(({ props }) => props.label === label)[0];

  expect(row("ziyi")?.props.sub).toBe("GitHub sign-in · official server");
  expect(row("Plan")?.props.value).toBe("Free");
  expect(row("Models")?.props.value).toBe("Anthropic");
  expect(row("Key bar")?.props.value).toBe("3 pages · 18 keys");
  expect(row("Dictation")?.props.menu.value).toBe("on_device");

  // Switching dictation persists to dictationModeStore.
  act(() => row("Dictation")?.props.menu.onSelect("keyboard"));
  expect(dictationModeStore.getState()).toBe("keyboard");

  // Tapping Plan pushes PaywallScreen; native swipe-back pops the subpage without closing Settings.
  act(() => row("Plan")?.props.onPress());
  expect(renderer.container.queryAll(({ type }) => type === "PaywallScreen")).toHaveLength(1);
  const planItem = renderer.container.queryAll(
    ({ type, props }) => type === "ScreenStackItem" && props.screenId === "settings-plan",
  )[0];
  expect(planItem?.props.stackPresentation).toBe("push");
  act(() => planItem?.props.onDismissed());
  expect(renderer.container.queryAll(({ type }) => type === "PaywallScreen")).toHaveLength(0);
  expect(onDone).not.toHaveBeenCalled();

  // Tapping Models and Key bar pushes their respective screens; Android hardware back pops each subpage first.
  platform.current = "android";
  act(() => renderer.render(screen(onDone)));

  act(() => row("Models")?.props.onPress());
  expect(renderer.container.queryAll(({ type }) => type === "ModelsScreen")).toHaveLength(1);
  act(() => dispatchBack());
  expect(renderer.container.queryAll(({ type }) => type === "ModelsScreen")).toHaveLength(0);

  act(() => row("Key bar")?.props.onPress());
  expect(renderer.container.queryAll(({ type }) => type === "KeyBarSettingsScreen")).toHaveLength(
    1,
  );
  act(() => dispatchBack());
  expect(renderer.container.queryAll(({ type }) => type === "KeyBarSettingsScreen")).toHaveLength(
    0,
  );

  // On root, Android back closes Settings.
  act(() => dispatchBack());
  expect(onDone).toHaveBeenCalledTimes(1);

  act(() => renderer.unmount());
  lastSignInProviderStore.clear();
  terminalKeyBarPagesStore.clear();
  dictationModeStore.clear();
});

it("says when the system notification settings could not be opened", async () => {
  const renderer = render(vi.fn());
  const row = renderer.container.queryAll(
    ({ props }) => props.testID === "settings-notification-status",
  )[0];
  await act(async () => row?.props.onPress());
  expect(system.alert).not.toHaveBeenCalled();
  system.openNotificationSettings.mockRejectedValueOnce(new Error("No settings"));
  await act(async () => row?.props.onPress());
  expect(system.alert).toHaveBeenCalledWith(
    "Could not open notification settings",
    "Open the system settings and allow notifications for Sigo.",
  );
  act(() => renderer.unmount());
});

it("hides the Dictation setting when this build has no system dictation", () => {
  dictation.available = false;
  const renderer = render(vi.fn());
  const rows = (label: string) => renderer.container.queryAll(({ props }) => props.label === label);

  expect(rows("Key bar")).toHaveLength(1);
  expect(rows("Dictation")).toHaveLength(0);

  act(() => renderer.unmount());
  dictation.available = true;
});

it("pushes Account -> Confirm computer sign-in as a nested stack and triggers Sign out", () => {
  const onDone = vi.fn();
  const onSignOut = vi.fn();
  const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
  act(() =>
    renderer.render(
      <SettingsScreen
        service={new URL("https://sigo.test")}
        account={{ name: "ziyi", email: "ziyi@example.test" }}
        computers={undefined}
        readAt={0}
        inboxes={[]}
        onDone={onDone}
        onOpenComputer={() => undefined}
        onSignOut={onSignOut}
      />,
    ),
  );

  const byTestID = (id: string) =>
    renderer.container.queryAll(({ props }) => props.testID === id)[0];

  act(() => byTestID("settings-account")?.props.onPress());
  expect(byTestID("settings-account-screen")).toBeDefined();

  // Pushing Confirm computer sign-in keeps Account mounted underneath so swipe-back returns to Account.
  act(() => byTestID("confirm-device-code")?.props.onPress());
  expect(
    renderer.container.queryAll(
      ({ type, props }) =>
        type === "ScreenStackItem" &&
        (props.screenId === "settings-account" || props.screenId === "settings-device-confirm"),
    ),
  ).toHaveLength(2);

  const confirmItem = renderer.container.queryAll(
    ({ type, props }) => type === "ScreenStackItem" && props.screenId === "settings-device-confirm",
  )[0];
  act(() => confirmItem?.props.onDismissed());
  expect(byTestID("settings-account-screen")).toBeDefined();

  act(() => byTestID("settings-sign-out")?.props.onPress());
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onSignOut).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
});
