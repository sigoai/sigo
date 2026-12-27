import { type Accessor, computed, effect, signal, Storage, untracked } from "nsh";
import { displays, Window } from "nsh/desktop";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import { SensitiveActionDialog } from "../account/index.ts";
import {
  type DesktopSettingsSection,
  normalizeDesktopSettingsSection,
} from "./settings-sections.ts";
import { SettingsContent, type SettingsContentProps } from "./SettingsContent.tsx";
import { SETTINGS_WINDOW_HEADER_HEIGHT } from "./SettingsPageFrame.tsx";

export const SETTINGS_WINDOW_ID = "settings";
/** Width is fixed. People can drag the height, and later openings keep it (Decision 0167). */
const SETTINGS_WINDOW_WIDTH = 760;
const SETTINGS_WINDOW_MIN_HEIGHT = 560;
const HEIGHT_STORAGE_KEY = "sigo.settings.height";

const keptHeight = signal(SETTINGS_WINDOW_MIN_HEIGHT);
void Storage.getItem(HEIGHT_STORAGE_KEY)
  .then((raw) => {
    const height = Number(raw);
    if (Number.isFinite(height) && height > SETTINGS_WINDOW_MIN_HEIGHT) keptHeight.set(height);
  })
  .catch(() => {
    // The default height is fine without storage.
  });

function keepHeight(height: number) {
  if (height === keptHeight() || height < SETTINGS_WINDOW_MIN_HEIGHT) return;
  keptHeight.set(height);
  void Storage.setItem(HEIGHT_STORAGE_KEY, String(height)).catch(() => {
    // This run still keeps the height.
  });
}

/** Open the app's Settings window, remembering the current section on ordinary entry. */
export function openSettings(section?: DesktopSettingsSection): void {
  void SigoShortcuts.setSettingsState(true, section ?? "");
}

type SettingsWindowProps = Omit<
  SettingsContentProps,
  "activeSection" | "onSelectSection" | "shortcuts"
> & {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly confirmationActive?: Accessor<boolean>;
  /** The window came to the front. */
  readonly onFront?: () => void;
};

function settingsWindowPlacement() {
  const main = Window.get("main")?.state();
  const workbench = main?.visible && main.display ? main : undefined;
  const screens = displays();
  const display = workbench?.display ?? screens.find((screen) => screen.primary) ?? screens[0];
  if (!display) {
    const size = { width: SETTINGS_WINDOW_WIDTH, height: SETTINGS_WINDOW_MIN_HEIGHT };
    return { size, minSize: size, maxSize: null, position: "center" as const };
  }

  const area = display.visibleBounds;
  const anchor = workbench?.bounds ?? area;
  const width = Math.min(SETTINGS_WINDOW_WIDTH, area.size.width);
  const height = Math.min(untracked(keptHeight), area.size.height);
  const x = Math.min(
    Math.max(anchor.origin.x + (anchor.size.width - width) / 2, area.origin.x),
    area.origin.x + area.size.width - width,
  );
  const y = Math.min(
    Math.max(anchor.origin.y + (anchor.size.height - height) / 2, area.origin.y),
    area.origin.y + area.size.height - height,
  );
  return {
    size: { width, height },
    minSize: { width, height: Math.min(SETTINGS_WINDOW_MIN_HEIGHT, area.size.height) },
    maxSize: { width, height: area.size.height },
    position: { x, y },
  };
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
    if (!snap.dialogs.settingsOpen || snap.settingsRequest === lastOpenRequest) return;
    lastOpenRequest = snap.settingsRequest;
    Window.get(SETTINGS_WINDOW_ID)?.focus();
  });

  effect(() => {
    const {
      dialogs: { settingsOpen },
      settingsSection,
    } = props.shortcuts();
    // Signing out leaves a page that only an account has.
    if (settingsOpen && settingsSection !== "account" && activeSection() === "account") {
      openSettings("account");
    }
  });

  return (
    <Window
      id={SETTINGS_WINDOW_ID}
      title="Settings"
      open={props.shortcuts().dialogs.settingsOpen}
      onOpenChange={({ open }) => {
        if (!open) void SigoShortcuts.setSettingsState(false, "");
      }}
      titleBar={{
        style: "hidden",
        height: SETTINGS_WINDOW_HEADER_HEIGHT,
        controlsOffset: { x: 18, y: 20 },
      }}
      defaultSize={placement().size}
      defaultPosition={placement().position}
      minSize={placement().minSize}
      maxSize={placement().maxSize}
      onBoundsChange={({ bounds }) => keepHeight(bounds.size.height)}
      onFocusChange={({ focused }) => {
        if (focused) props.onFront?.();
      }}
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
