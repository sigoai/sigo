import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const { handlers } = vi.hoisted(() => ({
  handlers: [] as { handler: () => boolean; active: boolean }[],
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
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: "Text",
  View: "View",
}));

vi.mock("../platform/theme/themeState.ts", () => ({
  useMobilePlatform: () => "ios",
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fillRegular: "#000", fg: "#000", statusDone: "#0f0", fgSubtle: "#888" }),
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
  TopAppBar: "TopAppBar",
}));

import { terminalFontSizeStore } from "../storage/preferences-storage.ts";
import { SettingsScreen } from "./settings-screen.tsx";

function dispatchBack(): boolean {
  for (const entry of handlers.toReversed()) {
    if (entry.active && entry.handler()) return true;
  }
  return false;
}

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
});

describe("SettingsScreen hardware back", () => {
  it("consumes hardware back to close Settings before handing back to the outer screen", () => {
    const parentBack = vi.fn(() => true);
    const parent = { handler: parentBack, active: true };
    handlers.push(parent);
    const onDone = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
    act(() => renderer.render(screen(onDone)));
    expect(handlers).toHaveLength(2);

    expect(dispatchBack()).toBe(true);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(parentBack).not.toHaveBeenCalled();

    act(() => renderer.unmount());
    expect(handlers).toEqual([parent]);
    // After Settings closes, hand back handling passes to the outer layer (terminal / home here).
    expect(dispatchBack()).toBe(true);
    expect(parentBack).toHaveBeenCalledTimes(1);
  });
});

it("shows the saved font size in Look and saves a new size", () => {
  terminalFontSizeStore.setState(26);
  const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
  act(() => renderer.render(screen(vi.fn())));
  const row = () => renderer.container.queryAll(({ props }) => props.label === "Font")[0];
  expect(row()?.props.menu.value).toBe("26");
  expect(row()?.props.menu.options).toContainEqual({ label: "26 pt", value: "26" });

  act(() => row()?.props.menu.onSelect("16"));
  expect(row()?.props.menu.value).toBe("16");
  expect(terminalFontSizeStore.getState()).toBe(16);
  act(() => renderer.unmount());
  terminalFontSizeStore.clear();
});
