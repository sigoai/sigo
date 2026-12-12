import type { TerminalScheme } from "@sigo/design-tokens";
import { useStore } from "@sigo/state/react";
import { QUICK_REPLY_KEYS } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";
import { Modal, StyleSheet, View } from "react-native";

import { computerStatus } from "../account/computer-status.ts";
import { isOfficial } from "../account/service-choice.ts";
import type { Computer } from "../account/use-computers.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import type { PageHeader } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { syncPushPreference } from "../push-notifications.ts";
import {
  appearancePreferenceStore,
  terminalFontSizeStore,
  terminalSchemeStore,
  type AppearancePreference,
} from "../storage/preferences-storage.ts";
import {
  Callout,
  FormScrollView,
  Icon,
  SettingsGroup,
  SettingsRow,
  Toggle,
  type IconName,
} from "../ui/index.ts";
import { openNotificationSettings, useNotificationStatus } from "./notification-status.ts";
import { setPreference, usePreferences } from "./preferences.ts";
import { flushPreferencePending, markPreferencePending } from "./push-preference-sync.ts";

// Settings screen follows the IOSSettings board on iOS and Android (design decisions 0061 & 0126).
// iOS: a system form sheet hosting a single-item native stack with a large "Settings" title and a native trailing
// "Done"; swiping the sheet down also dismisses it. Android: a full-screen modal with the M3 top app bar and "Done";
// hardware back dismisses it ahead of the navigation shell. The owner keeps the open state and mounts this only
// while Settings is open.
// See docs/design/manifest.json for board exceptions (Plan/Models/LAN direct/Dictation/Key bar subpage not built yet;
// Needs you opens system notification settings per ADR-0007).

const fontSizeOptions = [10, 11, 12, 13, 14, 16, 18, 20, 24];

const appearanceOptions: readonly { value: AppearancePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const terminalSchemeOptions: readonly { value: TerminalScheme; label: string }[] = [
  { value: "theme", label: "Follow appearance" },
  { value: "sigo", label: "Sigo" },
  { value: "contrast", label: "High contrast" },
  { value: "paper", label: "Paper" },
];

type BadgeTone = "accent" | "subtle" | "orange" | "done" | "violet";

function LookSettings() {
  const appearance = useStore(appearancePreferenceStore, (value) => value);
  const terminalScheme = useStore(terminalSchemeStore, (value) => value);
  const size = useStore(terminalFontSizeStore, (value) => value);
  const sizes = [...new Set([...fontSizeOptions, size])].sort((left, right) => left - right);
  return (
    <SettingsGroup
      caption="Look"
      footer="Pinch the terminal to change the font size. Only this phone changes; the computer keeps its own size."
    >
      <SettingsRow
        label="Appearance"
        leading={<RowIcon name="contrast-outline" tone="accent" />}
        menu={{
          title: "Appearance",
          options: appearanceOptions,
          value: appearance,
          onSelect: (value) => appearancePreferenceStore.setState(value),
          testID: "settings-appearance",
        }}
      />
      <SettingsRow
        label="Terminal theme"
        leading={<RowIcon name="terminal-outline" tone="subtle" />}
        menu={{
          title: "Terminal theme",
          options: terminalSchemeOptions,
          value: terminalScheme,
          onSelect: (value) => terminalSchemeStore.setState(value),
          testID: "settings-terminal-theme",
        }}
      />
      <SettingsRow
        label="Font"
        leading={<RowIcon name="text-outline" tone="subtle" />}
        menu={{
          title: "Terminal font size",
          options: sizes.map((points) => ({ value: String(points), label: `${points} pt` })),
          value: String(size),
          displayValue: `JetBrains Mono · ${size} pt`,
          onSelect: (value) => terminalFontSizeStore.setState(Number(value)),
          testID: "settings-terminal-font",
        }}
      />
    </SettingsGroup>
  );
}

/** Subtitle for a computer row: when online, include the number of terminals in its Inbox. */
function computerSub(computer: Computer, inbox: ComputerInbox | undefined, now: number) {
  const status = computerStatus(computer, now);
  if (!computer.online || !inbox?.inbox) return status;
  const { entries, fallback } = inbox.inbox;
  const count = (fallback ?? entries).length;
  return `${status} · ${count === 1 ? "1 terminal" : `${count} terminals`}`;
}

function RowIcon({ name, tone }: { name: IconName; tone: BadgeTone }) {
  const colors = useThemeColors();
  const backgroundColor = {
    accent: colors.accent,
    subtle: colors.fgSubtle,
    orange: colors.labelOrange,
    done: colors.statusDone,
    violet: colors.labelViolet,
  }[tone];
  return (
    <View style={[styles.rowIcon, { backgroundColor }]}>
      <Icon accessible={false} name={name} size={18} color={colors.fillSwitchThumb} />
    </View>
  );
}

function AccountBadge() {
  const colors = useThemeColors();
  return (
    <View style={[styles.accountBadge, { backgroundColor: colors.accentDim }]}>
      <View style={[styles.accountDot, { backgroundColor: colors.accent }]} />
    </View>
  );
}

function StatusDot({ online }: { online: boolean }) {
  const colors = useThemeColors();
  return (
    <View style={styles.dotBox}>
      <View
        style={[styles.dot, { backgroundColor: online ? colors.statusDone : colors.fgSubtle }]}
      />
    </View>
  );
}

/** Native navigation bar description for the Settings sheet. */
function settingsPageHeader(onDone: () => void, scrolled: boolean): PageHeader {
  return {
    title: "Settings",
    titleMode: "large",
    right: [
      {
        kind: "button",
        title: "Done",
        accessibilityLabel: "Done",
        variant: "done",
        onPress: onDone,
        testID: "settings-done",
      },
    ],
    scrolled,
  };
}

export function SettingsScreen({
  service,
  account,
  computers,
  readAt,
  inboxes,
  onDone,
  onOpenAccount,
  onOpenComputer,
}: {
  service: URL;
  account: { name: string; email: string };
  computers: readonly Computer[] | undefined;
  /** Timestamp when the computer list was read: used to compute offline duration. */
  readAt: number;
  inboxes: readonly ComputerInbox[];
  onDone: () => void;
  /** Account row: opens the existing account screen ("My computers" under Spaces). */
  onOpenAccount: () => void;
  onOpenComputer: (computer: Computer) => void;
}) {
  const preferences = usePreferences();
  const notificationStatus = useNotificationStatus();
  const [syncFailed, setSyncFailed] = useState(false);
  const [syncing, setSyncing] = useState<AbortController>();
  useEffect(() => () => syncing?.abort(), [syncing]);

  const platform = useMobilePlatform();
  const { scrolled, scrollProps } = usePageScrolled();

  async function changeDoneOnlyWhenAway(on: boolean) {
    syncing?.abort();
    const controller = new AbortController();
    setSyncing(controller);
    setSyncFailed(false);
    const online = inboxes.filter(({ connected }) => connected).map(({ computer }) => computer.id);
    const all = (computers ?? inboxes.map(({ computer }) => computer)).map(({ id }) => id);
    try {
      await setPreference("doneOnlyWhenAway", on);
      // Mark all computers under the account as pending sync first, then backfill online ones; offline ones are backfilled by usePushPreferenceSync on reconnect.
      await markPreferencePending(service, all);
      await flushPreferencePending(service, online, controller.signal, (ids, signal) =>
        syncPushPreference(service, ids, signal),
      );
    } catch {
      if (!controller.signal.aborted) setSyncFailed(true);
    } finally {
      if (!controller.signal.aborted) setSyncing(undefined);
    }
  }

  const official = isOfficial(service);
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={platform === "ios" ? "formSheet" : "fullScreen"}
      // iOS swipe-down dismissal; Android hardware back goes to the open dialog, ahead of the shell's BackHandler.
      onRequestClose={onDone}
    >
      <PageStack header={settingsPageHeader(onDone, scrolled)}>
        {/* The ScrollView is the stack item's first view, so UIKit tracks it for the large-title collapse. */}
        <FormScrollView
          testID="settings"
          style={styles.screen}
          className="bg-surface-grouped"
          contentContainerClassName="px-4 py-4 gap-5"
          {...scrollProps}
        >
          <SettingsGroup caption="Account">
            <SettingsRow
              label={account.name}
              sub={`${account.email} · ${official ? "official server" : `custom server ${service.host}`}`}
              leading={<AccountBadge />}
              chevron
              accessibilityRole="button"
              onPress={onOpenAccount}
              testID="settings-account"
            />
          </SettingsGroup>
          <SettingsGroup
            caption="Computers"
            footer="Install Sigo on a computer and sign in with the same account to add it."
          >
            {computers?.length ? (
              computers.map((computer) => {
                const sub = computerSub(
                  computer,
                  inboxes.find((inbox) => inbox.computer.id === computer.id),
                  readAt,
                );
                return (
                  <SettingsRow
                    key={computer.id}
                    label={computer.name}
                    sub={sub}
                    leading={<StatusDot online={computer.online} />}
                    chevron={computer.online}
                    accessibilityRole="button"
                    accessibilityLabel={`${computer.name}, ${sub}`}
                    {...(computer.online && { onPress: () => onOpenComputer(computer) })}
                    testID={`settings-computer-${computer.id}`}
                  />
                );
              })
            ) : (
              <SettingsRow label={computers ? "No computers yet" : "Loading computers…"} />
            )}
          </SettingsGroup>
          <LookSettings />
          <SettingsGroup caption="Notifications">
            <SettingsRow
              label="Needs you"
              sub={notificationStatus ?? "Checking system notification settings…"}
              leading={<RowIcon name="notifications-outline" tone="orange" />}
              chevron
              accessibilityRole="button"
              accessibilityLabel={`Needs you, ${notificationStatus ?? ""}, open system notification settings`}
              onPress={() => void openNotificationSettings().catch(() => undefined)}
              testID="settings-notification-status"
            />
            <SettingsRow
              label="Done"
              sub="Notify only when away from computer"
              leading={<RowIcon name="checkmark-circle-outline" tone="done" />}
              control={
                <Toggle
                  on={preferences.doneOnlyWhenAway}
                  onChange={(on) => void changeDoneOnlyWhenAway(on)}
                  accessibilityLabel="Done, notify only when away from computer"
                  testID="settings-done-only-when-away"
                />
              }
            />
          </SettingsGroup>
          {syncFailed && (
            <Callout tone="destructive" alert testID="settings-push-sync-failed">
              Could not sync notification settings to all computers. Check your network and toggle
              again.
            </Callout>
          )}
          <SettingsGroup caption="Input">
            <SettingsRow
              label="Key bar"
              leading={<RowIcon name="keypad-outline" tone="violet" />}
              value={`${QUICK_REPLY_KEYS.length} keys`}
            />
          </SettingsGroup>
        </FormScrollView>
      </PageStack>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  rowIcon: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  accountBadge: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  accountDot: { width: 12, height: 12, borderRadius: 999 },
  dotBox: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  dot: { width: 9, height: 9, borderRadius: 999 },
});
