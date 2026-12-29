import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, platform, system, sheet, cloud } = vi.hoisted(() => {
  const handlers: { handler: () => boolean; active: boolean }[] = [];
  const platform: { current: "ios" | "android" } = { current: "ios" };
  const permission: { current: "allowed" | "denied" | "unasked" } = { current: "allowed" };
  const sheet: {
    open: boolean;
    settle?: (outcome: { status: string; value?: () => void }) => void;
  } = { open: false };
  const deletion: { pending: boolean; failure?: string | undefined; confirm: () => void } = {
    pending: false,
    confirm: vi.fn(),
  };
  const cloud: { usage: object | undefined; isError: boolean; refetch: () => Promise<void> } = {
    usage: undefined,
    isError: false,
    refetch: vi.fn(async () => undefined),
  };
  const system = {
    alert: vi.fn(),
    openNotificationSettings: vi.fn(async () => undefined),
    permission,
    dictation: true,
    deletion,
  };
  return { handlers, platform, system, sheet, cloud };
});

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
  Platform: { OS: "ios", Version: "26.0", isPad: true },
  Pressable: "Pressable",
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1, absoluteFill: {} },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 1024, height: 768 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }),
}));
vi.mock("../platform/theme/themeState.ts", () => ({
  useMobilePlatform: () => platform.current,
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../platform/theme/useTerminalPalette.ts", () => ({
  useTerminalPalette: () => ({ ansi: [] }),
}));
vi.mock("../platform/theme/elevation.ts", () => ({ useElevations: () => ({}) }));
vi.mock("./notification-status.ts", () => ({
  useNotificationPermission: () => system.permission.current,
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
vi.mock("../account/service-choice.ts", () => ({
  isOfficial: (service: URL) => service.host === "sigo.test",
}));
vi.mock("../account/device-confirm.tsx", () => ({ DeviceConfirmScreen: "DeviceConfirmScreen" }));
vi.mock("../account/account-deletion.tsx", () => ({ useAccountDeletion: () => system.deletion }));
vi.mock("../account/spaces-scroll.tsx", async () => {
  const { createContext } = await import("react");
  return { SpacesScrollContext: createContext({}) };
});
vi.mock("../account/account-client.ts", () => ({ readBearer: async () => undefined }));
vi.mock("./use-mobile-cloud-usage.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./use-mobile-cloud-usage.ts")>()),
  useMobileCloudUsage: () => cloud,
}));
vi.mock("./models-screen.tsx", () => ({ ModelsScreen: "ModelsScreen" }));
vi.mock("./paywall-screen.tsx", () => ({ PaywallScreen: "PaywallScreen" }));
vi.mock("../dictation/voice-dictation.ts", () => ({
  systemDictationAvailable: () => system.dictation,
}));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  Menu: "Menu",
  PersonMark: "PersonMark",
  Sheet: "Sheet",
  SheetScrollView: "SheetScrollView",
  Skeleton: "Skeleton",
  Slider: "Slider",
  Toggle: "Toggle",
  TERMINAL_KEY_PAGES: [
    {
      id: "common",
      keys: [
        { id: "escape", glyph: "esc" },
        { id: "arrows", glyph: "", arrows: true },
      ],
    },
    { id: "control", keys: [{ id: "ctrl-c", glyph: "^C" }] },
    { id: "symbols", keys: [{ id: "slash", glyph: "/" }] },
  ],
  // The native sheet: it answers `present` only once it has left the screen.
  useSheet: () => SHEET,
}));

const SHEET = {
  present: () => {
    sheet.open = true;
    return new Promise((resolve) => {
      sheet.settle = (outcome) => {
        sheet.open = false;
        resolve(outcome);
      };
    });
  },
  confirm: (value: () => void) => sheet.settle?.({ status: "confirmed", value }),
  cancel: () => sheet.settle?.({ status: "cancelled" }),
};

import {
  appearancePreferenceStore,
  dictationModeStore,
  terminalFontSizeStore,
  terminalKeyBarPagesStore,
  terminalSchemeStore,
} from "../storage/preferences-storage.ts";
import { SettingsScreen } from "./settings-screen.tsx";

const onDone = vi.fn();

function screen(props: Partial<ComponentProps<typeof SettingsScreen>> = {}) {
  return (
    <SettingsScreen
      service={new URL("https://sigo.test")}
      account={{ name: "ziyi", email: "ziyi@example.test" }}
      computers={undefined}
      inboxes={[]}
      onDone={onDone}
      onSignOut={() => undefined}
      onDeleteAccount={async () => undefined}
      {...props}
    />
  );
}

function render(props?: Partial<ComponentProps<typeof SettingsScreen>>) {
  const renderer = createRoot({ textComponentTypes: ["Text", "Button", "Callout"] });
  act(() => renderer.render(screen(props)));
  const all = (id: string) => renderer.container.queryAll((node) => node.props.testID === id);
  const get = (id: string) => {
    const [node] = all(id);
    if (!node) throw new Error(`${id} is not on the screen`);
    return node;
  };
  return {
    renderer,
    all,
    get,
    // As React Native does, with the event: a handler with an optional argument would take it for one.
    press: (id: string) => act(async () => get(id).props.onPress({ nativeEvent: {} })),
    text: () => JSON.stringify(renderer.container.toJSON()),
    again: (next: Partial<ComponentProps<typeof SettingsScreen>>) =>
      act(() => renderer.render(screen(next))),
  };
}

beforeEach(() => {
  onDone.mockReset();
  system.alert.mockReset();
  system.permission.current = "allowed";
  system.dictation = true;
  system.deletion.failure = undefined;
  cloud.usage = { plan: "pro", usedSeconds: 1440, limitSeconds: 3600 };
  cloud.isError = false;
  platform.current = "ios";
});
afterEach(() => {
  handlers.length = 0;
});

function dispatchBack(): boolean {
  for (const entry of handlers.toReversed()) if (entry.active && entry.handler()) return true;
  return false;
}

describe("on iPhone: one sheet (decision 0236)", () => {
  it("opens a page in place of the first one, goes back page by page and closes once", async () => {
    const { get, all, press, renderer } = render();
    expect(sheet.open).toBe(true);
    expect(get("settings-page-open")).toBeDefined();
    expect(all("settings-back")).toHaveLength(0);

    await press("settings-account");
    await press("settings-plan");
    await press("settings-compare-plans");
    expect(renderer.container.queryAll(({ type }) => type === "PaywallScreen")).toHaveLength(1);
    for (const page of ["plan", "account", "open"]) {
      await press("settings-back");
      expect(get(`settings-page-${page}`)).toBeDefined();
    }

    expect(onDone).not.toHaveBeenCalled();
    await press("settings-close");
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("starts with the page that was asked for, and Back leads to its parent", async () => {
    const { get, press } = render({ initialPage: "appearance" });
    expect(get("settings-page-appearance")).toBeDefined();
    await press("settings-back");
    expect(get("settings-page-open")).toBeDefined();
  });

  it("signs out only after the sheet has left the screen", async () => {
    const onSignOut = vi.fn(() => expect(sheet.open).toBe(false));
    const { press } = render({ onSignOut });
    await press("settings-account");
    await press("settings-sign-out");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("becomes the window when there is room for one, on the same page and without closing", async () => {
    const { get, press, again, renderer } = render();
    await press("settings-keyboard");
    const settle = sheet.settle;
    again({ split: true });
    await act(async () => settle?.({ status: "cancelled" }));
    expect(get("settings-page-keyboard")).toBeDefined();
    expect(renderer.container.queryAll(({ type }) => type === "Modal")).toHaveLength(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("opens the account elsewhere when it cannot be left from here", async () => {
    const onOpenAccount = vi.fn();
    const { press } = render({ onSignOut: undefined, onDeleteAccount: undefined, onOpenAccount });
    await press("settings-account");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onOpenAccount).toHaveBeenCalledTimes(1);
  });
});

it("on a wide screen the list stays beside the page, and only a page inside a page has Back", async () => {
  const { get, all, press } = render({ split: true });
  expect(get("settings-page-appearance")).toBeDefined();
  expect(all("settings-back")).toHaveLength(0);
  await press("settings-account");
  expect(all("settings-back")).toHaveLength(0);
  await press("settings-confirm-device");
  expect(get("settings-list")).toBeDefined();
  expect(get("settings-account").props.accessibilityState).toEqual({ selected: true });
  await press("settings-back");
  expect(get("settings-page-account")).toBeDefined();
  await press("settings-close");
  expect(onDone).toHaveBeenCalledTimes(1);
});

it("on Android every page is a page of its own, and Back leaves them one by one before the shell hears it", async () => {
  platform.current = "android";
  const shellBack = vi.fn(() => true);
  handlers.push({ handler: shellBack, active: true });
  const { all, get, renderer, press } = render();
  const modal = renderer.container.queryAll(
    ({ type, props }) => type === "ScreenStackItem" && props.screenId === "settings-modal",
  )[0];
  expect(modal?.props.stackPresentation).toBe("fullScreenModal");
  await press("settings-account");
  await press("settings-plan");
  expect(all("settings-back")).toHaveLength(3);
  act(() => void dispatchBack());
  expect(all("settings-page-plan")).toHaveLength(0);
  expect(get("settings-page-account")).toBeDefined();
  act(() => void dispatchBack());
  expect(onDone).not.toHaveBeenCalled();
  act(() => void dispatchBack());
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(shellBack).not.toHaveBeenCalled();
});

describe("Account and Plan", () => {
  it("names a server of one's own, and says when the account could not be deleted", async () => {
    system.deletion.failure = "Could not delete the account.";
    const { get, all, press, again } = render();
    await press("settings-account");
    expect(all("settings-server")).toHaveLength(0);
    again({ service: new URL("https://sigo.example.com") });
    expect(JSON.stringify(get("settings-server").toJSON())).toContain("sigo.example.com");
    await press("settings-delete-account");
    expect(system.deletion.confirm).toHaveBeenCalledTimes(1);
    expect(get("settings-delete-account").props.accessibilityLabel).toContain(
      "Could not delete the account.",
    );
  });

  it("shows today's cloud time, nothing before it is known, and a way to ask again", async () => {
    const { text, press, again, all } = render({ initialPage: "plan" });
    expect(text()).toContain("24 min of 1 h");
    cloud.usage = undefined;
    again({});
    expect(all("settings-plan-name")).toHaveLength(0);
    expect(text()).not.toContain("Free");
    cloud.isError = true;
    again({});
    await press("settings-plan-error-action");
    expect(cloud.refetch).toHaveBeenCalledTimes(1);
  });
});

describe("Notifications", () => {
  it("offers the choices only while the phone lets Sigo notify", () => {
    const { all, text, again } = render({ initialPage: "notifications" });
    expect(all("settings-done-only-when-away")).toHaveLength(1);
    system.permission.current = "denied";
    again({});
    expect(all("settings-done-only-when-away")).toHaveLength(0);
    expect(text()).toContain("keeps Sigo quiet");
    system.permission.current = "unasked";
    again({});
    expect(text()).toContain("Allow notifications");
  });

  it("says when the phone's settings could not be opened", async () => {
    system.permission.current = "denied";
    system.openNotificationSettings.mockRejectedValueOnce(new Error("No settings"));
    const { press } = render({ initialPage: "notifications" });
    await press("settings-notifications-off-action");
    expect(system.alert).toHaveBeenCalledWith(
      "Could not open notification settings",
      "Open the system settings and allow notifications for Sigo.",
    );
  });
});

describe("Appearance and Keyboard", () => {
  it("keeps the theme, the terminal's colors and its text size", async () => {
    terminalFontSizeStore.setState(26);
    const { get, press } = render({ initialPage: "appearance" });
    await press("settings-theme-dark");
    expect(appearancePreferenceStore.getState()).toBe("dark");
    expect(get("settings-theme-dark").props.accessibilityState).toEqual({ checked: true });
    act(() => get("settings-terminal-theme").props.onSelect("contrast"));
    expect(terminalSchemeStore.getState()).toBe("contrast");
    // A size that was pinched past the slider's end is its end until a smaller one is chosen.
    expect(get("settings-terminal-size-slider").props).toMatchObject({ value: 26, max: 26 });
    act(() => get("settings-terminal-size-slider").props.onChange(16));
    expect(terminalFontSizeStore.getState()).toBe(16);
    expect(get("settings-terminal-size-slider").props.max).toBe(20);
    appearancePreferenceStore.clear();
    terminalSchemeStore.clear();
    terminalFontSizeStore.clear();
  });

  it("turns pages of keys off, but never the last one", () => {
    const { get } = render({ initialPage: "keyboard" });
    const page = (id: string) => get(`settings-key-bar-page-${id}`).props;
    act(() => page("control").onChange(false));
    act(() => page("symbols").onChange(false));
    expect(terminalKeyBarPagesStore.getState()).toEqual(["common"]);
    expect(page("common").disabled).toBe(true);
    act(() => page("common").onChange(false));
    expect(terminalKeyBarPagesStore.getState()).toEqual(["common"]);
    act(() => page("control").onChange(true));
    expect(terminalKeyBarPagesStore.getState()).toEqual(["common", "control"]);
    terminalKeyBarPagesStore.clear();
  });

  it("offers dictation only in a build that has it", () => {
    const { get } = render({ initialPage: "keyboard" });
    act(() => get("settings-dictation").props.onSelect("keyboard"));
    expect(dictationModeStore.getState()).toBe("keyboard");
    dictationModeStore.clear();
    system.dictation = false;
    expect(render({ initialPage: "keyboard" }).all("settings-dictation")).toHaveLength(0);
  });
});
