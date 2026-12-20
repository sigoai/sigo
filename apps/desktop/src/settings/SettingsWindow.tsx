import { type Accessor, computed, effect } from "nsh";
import { displays, Window } from "nsh/desktop";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import { SensitiveActionDialog } from "../account/index.ts";
import {
  type DesktopSettingsSection,
  normalizeDesktopSettingsSection,
} from "./settings-sections.ts";
import {
  SETTINGS_WINDOW_HEADER_HEIGHT,
  SettingsContent,
  type SettingsContentProps,
} from "./SettingsDialog.tsx";

export const SETTINGS_WINDOW_ID = "settings";
const SETTINGS_WINDOW_SIZE = { width: 740, height: 570 };

/** Open the app's Settings window, remembering the current section on ordinary entry. */
export function openSettings(section?: DesktopSettingsSection): void {
  void SigoShortcuts.setSettingsState(true, section ?? "");
}

type SettingsWindowProps = Omit<
  SettingsContentProps,
  "activeSection" | "onSelectSection" | "onClose" | "shortcuts"
> & {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly confirmationActive?: Accessor<boolean>;
};

function settingsWindowPlacement() {
  const main = Window.get("main")?.state();
  const workbench = main?.visible && main.display ? main : undefined;
  const screens = displays();
  const display = workbench?.display ?? screens.find((screen) => screen.primary) ?? screens[0];
  if (!display) return { size: SETTINGS_WINDOW_SIZE, position: "center" as const };

  const area = display.visibleBounds;
  const anchor = workbench?.bounds ?? area;
  const width = Math.min(SETTINGS_WINDOW_SIZE.width, area.size.width);
  const height = Math.min(SETTINGS_WINDOW_SIZE.height, area.size.height);
  const x = Math.min(
    Math.max(anchor.origin.x + (anchor.size.width - width) / 2, area.origin.x),
    area.origin.x + area.size.width - width,
  );
  const y = Math.min(
    Math.max(anchor.origin.y + (anchor.size.height - height) / 2, area.origin.y),
    area.origin.y + area.size.height - height,
  );
  return { size: { width, height }, position: { x, y } };
}

/** One nonmodal, application-level window. Existing page controllers remain app-scoped. */
export function SettingsWindow(props: SettingsWindowProps) {
  const signedIn = () => props.account?.().phase === "signedIn";
  const activeSection = computed(() =>
    normalizeDesktopSettingsSection(props.shortcuts().settingsSection, signedIn()),
  );
  const placement = computed(settingsWindowPlacement);
  let lastOpenRequest = -1;
  effect(() => {
    const snap = props.shortcuts();
    if (!snap.settingsOpen || snap.settingsRequest === lastOpenRequest) return;
    lastOpenRequest = snap.settingsRequest;
    Window.get(SETTINGS_WINDOW_ID)?.focus();
  });

  effect(() => {
    if (
      props.shortcuts().settingsOpen &&
      props.shortcuts().settingsSection === "tokens" &&
      !signedIn()
    ) {
      openSettings("account");
    }
  });

  return (
    <Window
      id={SETTINGS_WINDOW_ID}
      title="Settings"
      open={props.shortcuts().settingsOpen}
      onOpenChange={({ open }) => {
        if (!open) void SigoShortcuts.setSettingsState(false, "");
      }}
      titleBar={{
        style: "hidden",
        height: SETTINGS_WINDOW_HEADER_HEIGHT,
        controlsOffset: { x: 18, y: 19 },
      }}
      defaultSize={placement().size}
      defaultPosition={placement().position}
      resizable={false}
      minimizable={false}
      maximizable={false}
      movable
      closable
      closeOnPress
    >
      {() => (
        <>
          <SettingsContent
            {...props}
            activeSection={activeSection}
            onSelectSection={openSettings}
          />
          {props.account && props.confirmationActive ? (
            <SensitiveActionDialog account={props.account} active={props.confirmationActive} />
          ) : null}
        </>
      )}
    </Window>
  );
}
