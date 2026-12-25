import { type Accessor, cleanup, effect, Notifications, signal } from "nsh";
import type { NotificationPermission } from "nsh";
import { focusedWindow, Window } from "nsh/desktop";

import {
  notificationSettings,
  type NotificationSettings,
  setNotificationSettings,
} from "../notifications/index.ts";
import {
  openLink,
  SettingsButton,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "../ui/index.ts";

const SYSTEM_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=sh.sigo.desktop";

const CHOICES = [
  { name: "needsYou", label: "Needs you" },
  { name: "done", label: "Finishes" },
] as const;

/** What may interrupt you (Decision 0167). Never for the terminal you look at, or a muted one. */
export function NotificationSettingsSection(props: {
  /** Fixtures name a permission. The app asks macOS. */
  readonly permission?: Accessor<NotificationPermission>;
}) {
  const answered = signal<NotificationPermission>("default");
  const permission = () => props.permission?.() ?? answered();

  async function read(ask: () => Promise<NotificationPermission>) {
    // An unsigned development build cannot show notifications and reads as denied.
    answered.set(await ask().catch(() => "denied" as const));
  }

  effect(() => {
    if (props.permission) return;
    void read(() => Notifications.permission());
    // The answer can change in System Settings, so look again on the way back.
    const settings = focusedWindow() ?? Window.get("settings");
    const off = settings?.on("focusChange", ({ focused }) => {
      if (focused) void read(() => Notifications.permission());
    });
    if (off) cleanup(off);
  });

  async function choose(name: keyof NotificationSettings, enabled: boolean) {
    const first = enabled && permission() === "default";
    // Both read off until macOS has been asked, so the first choice turns on only itself.
    setNotificationSettings({ ...(first && { needsYou: false, done: false }), [name]: enabled });
    if (first) await read(() => Notifications.requestPermission());
  }

  return (
    <SettingsSection testID="desk-settings-notifications" title="Notify me when an agent">
      {() =>
        permission() === "denied" ? (
          <SettingsRow title="Notifications are off in macOS">
            <SettingsButton
              testID="desk-settings-notifications-open-system"
              variant="fix"
              label="Open System Settings"
              onPress={() => void openLink(SYSTEM_SETTINGS_URL, "System Settings")}
            />
          </SettingsRow>
        ) : (
          CHOICES.map(({ name, label }) => (
            <SettingsRow title={label}>
              <SettingsSwitch
                testID={`desk-settings-notifications-${name}`}
                accessibilityLabel={label}
                // Until macOS has been asked, nothing can arrive, so the switch reads off.
                checked={permission() === "granted" && notificationSettings()[name]}
                onChange={(enabled) => void choose(name, enabled)}
              />
            </SettingsRow>
          ))
        )
      }
    </SettingsSection>
  );
}
