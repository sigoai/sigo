import { type Accessor, computed, effect, signal } from "nsh";
import { currentWindow, displays, Window } from "nsh/desktop";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import { SensitiveActionDialog } from "../account/index.ts";
import {
  type DesktopSettingsSection,
  normalizeDesktopSettingsSection,
  visibleSettingsNavItems,
} from "./settings-sections.ts";
import { SettingsContent, type SettingsContentProps } from "./SettingsDialog.tsx";

export const SETTINGS_WINDOW_ID = "settings";
export const SETTINGS_WINDOW_WIDTH = 780;

/** Open the app's Settings window, remembering the current section on ordinary entry. */
export function openSettings(section?: DesktopSettingsSection): void {
  void SigoShortcuts.setSettingsState(true, section ?? "");
}

type SettingsWindowProps = Omit<
  SettingsContentProps,
  "activeSection" | "onSelectSection" | "onClose" | "onContentHeight" | "shortcuts"
> & {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly confirmationActive?: Accessor<boolean>;
};

function navigationHeight(signedIn: boolean): number {
  // Sidebar padding, account card and gap, followed by 30-point section rows and 2-point gaps.
  return 20 + 46 + 8 + visibleSettingsNavItems(signedIn).length * 32;
}

function SettingsWindowBody(
  props: SettingsWindowProps & {
    readonly activeSection: Accessor<DesktopSettingsSection>;
  },
) {
  const window = currentWindow();
  const pageHeight = signal(0);
  const signedIn = () => props.account?.().phase === "signedIn";

  effect(() => {
    const state = window.state();
    if (!state) return;
    const { bounds, contentBounds } = state;
    const displayId = typeof state.display === "string" ? state.display : state.display?.id;
    const display = displays().find((candidate) => candidate.id === displayId);
    if (!display) return;
    const available = display.visibleBounds;
    const titleBarHeight = bounds.size.height - contentBounds.size.height;
    const minimumHeight = navigationHeight(signedIn());
    const idealHeight = Math.max(minimumHeight, 38 + Math.ceil(pageHeight()));
    const desiredHeight = Math.min(idealHeight, 632, available.size.height - titleBarHeight);
    const height = desiredHeight + titleBarHeight;
    const bottom = available.origin.y + available.size.height;
    const top = Math.max(available.origin.y, Math.min(bounds.origin.y, bottom - height));
    if (Math.abs(height - bounds.size.height) > 1) {
      window.setBounds({ origin: { y: top }, size: { height } });
    }
  });

  return (
    <>
      <SettingsContent
        {...props}
        activeSection={props.activeSection}
        onSelectSection={openSettings}
        onContentHeight={(height) => pageHeight.set(height)}
      />
      {props.account && props.confirmationActive ? (
        <SensitiveActionDialog account={props.account} active={props.confirmationActive} />
      ) : null}
    </>
  );
}

/** One nonmodal, application-level window. Existing page controllers remain app-scoped. */
export function SettingsWindow(props: SettingsWindowProps) {
  const signedIn = () => props.account?.().phase === "signedIn";
  const activeSection = computed(() =>
    normalizeDesktopSettingsSection(props.shortcuts().settingsSection, signedIn()),
  );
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
      titleBar={{ style: "default" }}
      defaultSize={{ width: SETTINGS_WINDOW_WIDTH, height: navigationHeight(signedIn()) }}
      defaultPosition="center"
      resizable={false}
      minimizable={false}
      maximizable={false}
      movable
      closable
      closeOnPress
      restoreBounds
    >
      {() => <SettingsWindowBody {...props} activeSection={activeSection} />}
    </Window>
  );
}
