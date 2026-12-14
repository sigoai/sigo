import type { AccountProvider } from "@sigo/accounts/contract";
import type { TerminalScheme } from "@sigo/design-tokens";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { DeleteAccountGroup } from "../account/account-deletion.tsx";
import { computerStatus } from "../account/computer-status.ts";
import { DeviceConfirmScreen } from "../account/device-confirm.tsx";
import { isOfficial } from "../account/service-choice.ts";
import { SpacesScrollContext } from "../account/spaces-scroll.tsx";
import type { Computer } from "../account/use-computers.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useNativeHeaderConfig } from "../page-header/native-header-config.tsx";
import type { PageHeader } from "../page-header/page-header.ts";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { syncPushPreference } from "../push-notifications.ts";
import {
  appearancePreferenceStore,
  dictationModeStore,
  lastSignInProviderStore,
  terminalFontSizeStore,
  terminalKeyBarPagesStore,
  terminalSchemeStore,
  type AppearancePreference,
  type DictationMode,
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
import { formatKeyBarSummary, KeyBarSettingsScreen } from "./key-bar-settings-screen.tsx";
import { ModelsScreen, useAccountModelsSummary } from "./models-screen.tsx";
import { openNotificationSettings, useNotificationStatus } from "./notification-status.ts";
import { PaywallScreen } from "./paywall-screen.tsx";
import { setPreference, usePreferences } from "./preferences.ts";
import { flushPreferencePending, markPreferencePending } from "./push-preference-sync.ts";
import { useMobileCloudUsage } from "./use-mobile-cloud-usage.ts";

// Settings screen follows the IOSSettings board on iOS and Android (design decisions 0061 & 0126).
// iOS: a native ScreenStack pageSheet modal hosting a nested ScreenStack (large "Settings" root title +
// trailing "Done", pushing Account / Plan / Models / Key bar with native swipe-back). Android: full-screen
// ScreenStack modal with M3 top app bar; hardware back pops any open subpage first, then closes Settings
// ahead of the navigation shell.
// See docs/design/manifest.json for remaining transport/OS exceptions (LAN direct, ADR-0007 Needs you system link).

type SettingsSubpage = "account" | "device-confirm" | "plan" | "models" | "key-bar";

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

const PROVIDER_SIGN_IN_LABEL: Record<AccountProvider, string> = {
  github: "GitHub sign-in",
  google: "Google sign-in",
  apple: "Apple sign-in",
};

function dictationOptions(
  platform: "ios" | "android",
): readonly { value: DictationMode; label: string }[] {
  return [
    { value: "on_device", label: platform === "ios" ? "Apple on-device" : "On-device" },
    { value: "keyboard", label: "System keyboard" },
    { value: "off", label: "Off" },
  ];
}

function accountSubtitle(
  email: string,
  provider: AccountProvider | undefined,
  service: URL,
): string {
  const server = isOfficial(service) ? "official server" : `custom server ${service.host}`;
  const lead = provider ? PROVIDER_SIGN_IN_LABEL[provider] : email;
  return `${lead} · ${server}`;
}

type BadgeTone = "accent" | "subtle" | "orange" | "done" | "violet" | "danger";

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
    danger: colors.danger,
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

/** Native navigation bar description for the Settings sheet root. */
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

function subpageHeader(
  subpage: SettingsSubpage,
  onDone: () => void,
  scrolled: boolean,
): PageHeader {
  const title =
    subpage === "account"
      ? "Account"
      : subpage === "device-confirm"
        ? "Confirm sign-in"
        : subpage === "plan"
          ? "Plan"
          : subpage === "models"
            ? "Models"
            : "Key bar";
  return {
    title,
    titleMode: subpage === "models" ? "large" : "standard",
    backTitle: subpage === "device-confirm" ? "Account" : "Settings",
    right: [
      {
        kind: "button",
        title: "Done",
        accessibilityLabel: "Done",
        variant: "done",
        onPress: onDone,
        testID: "settings-subpage-done",
      },
    ],
    scrolled,
  };
}

function SettingsSubpageItem({
  subpage,
  service,
  account,
  computers,
  currentPlan,
  surfaceStyle,
  onConfirmDevice,
  onOpenTerminal,
  onSignOut,
  onDeleteAccount,
  onBack,
  onDone,
}: {
  readonly subpage: SettingsSubpage;
  readonly service: URL;
  readonly account: { name: string; email: string };
  readonly computers: readonly Computer[] | undefined;
  readonly currentPlan: "free" | "pro" | "max";
  readonly surfaceStyle: { readonly backgroundColor: string };
  readonly onConfirmDevice: () => void;
  readonly onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
  readonly onSignOut?: (() => void) | undefined;
  readonly onDeleteAccount?: (() => Promise<void>) | undefined;
  readonly onBack: () => void;
  readonly onDone: () => void;
}) {
  const { scrolled, scrollProps } = usePageScrolled();
  const headerConfig = useNativeHeaderConfig(subpageHeader(subpage, onDone, scrolled));
  return (
    <ScreenStackItem
      screenId={`settings-${subpage}`}
      activityState={2}
      style={StyleSheet.absoluteFill}
      contentStyle={surfaceStyle}
      headerConfig={headerConfig}
      stackPresentation="push"
      stackAnimation="default"
      gestureEnabled
      fullScreenSwipeEnabled={false}
      onDismissed={onBack}
    >
      {subpage === "account" ? (
        <FormScrollView
          testID="settings-account-screen"
          style={styles.screen}
          className="bg-surface-grouped"
          contentContainerClassName="px-4 py-4 gap-5"
          {...scrollProps}
        >
          <SettingsGroup caption="Account">
            <SettingsRow label={account.name} sub={`${account.email} · ${service.host}`} />
            <SettingsRow
              label="Confirm computer sign-in"
              sub="Enter the device code shown by sigo login"
              chevron
              accessibilityRole="button"
              onPress={onConfirmDevice}
              testID="confirm-device-code"
            />
          </SettingsGroup>
          {onSignOut && (
            <SettingsGroup>
              <SettingsRow
                label="Sign out"
                destructive
                onPress={() => {
                  onDone();
                  onSignOut();
                }}
                accessibilityRole="button"
                testID="settings-sign-out"
              />
            </SettingsGroup>
          )}
          {onDeleteAccount && (
            <DeleteAccountGroup
              name={account.name}
              computers={computers?.length}
              onDelete={async () => {
                await onDeleteAccount();
                onDone();
              }}
            />
          )}
        </FormScrollView>
      ) : subpage === "device-confirm" ? (
        <SpacesScrollContext value={scrollProps}>
          <DeviceConfirmScreen service={service} accountName={account.name} onDone={onBack} />
        </SpacesScrollContext>
      ) : subpage === "plan" ? (
        <PaywallScreen currentPlan={currentPlan} onDone={onBack} scrollProps={scrollProps} />
      ) : subpage === "models" ? (
        <ModelsScreen
          service={service}
          computers={computers}
          scrollProps={scrollProps}
          onOpenTerminal={onOpenTerminal}
        />
      ) : (
        <KeyBarSettingsScreen scrollProps={scrollProps} />
      )}
    </ScreenStackItem>
  );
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
  onOpenTerminal,
  onSignOut,
  onDeleteAccount,
}: {
  service: URL;
  account: { name: string; email: string };
  computers: readonly Computer[] | undefined;
  /** Timestamp when the computer list was read: used to compute offline duration. */
  readAt: number;
  inboxes: readonly ComputerInbox[];
  onDone: () => void;
  /** Legacy callback when account actions are hosted outside Settings; if signOut/delete handlers are provided, pushes Account subpage inside Settings. */
  onOpenAccount?: (() => void) | undefined;
  onOpenComputer: (computer: Computer) => void;
  onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
  onSignOut?: (() => void) | undefined;
  onDeleteAccount?: (() => Promise<void>) | undefined;
}) {
  const preferences = usePreferences();
  const notificationStatus = useNotificationStatus();
  const [subpage, setSubpage] = useState<SettingsSubpage>();
  const [syncFailed, setSyncFailed] = useState(false);
  const [syncing, setSyncing] = useState<AbortController>();
  useEffect(() => () => syncing?.abort(), [syncing]);

  const platform = useMobilePlatform();
  const colors = useThemeColors();
  const surfaceStyle = { backgroundColor: colors.surfaceGrouped };
  const { scrolled, scrollProps } = usePageScrolled();
  const rootHeaderConfig = useNativeHeaderConfig(settingsPageHeader(onDone, scrolled));

  const signInProvider = useStore(lastSignInProviderStore, (map) => map[service.origin]);
  const keyBarPageIds = useStore(terminalKeyBarPagesStore, (value) => value);
  const dictationMode = useStore(dictationModeStore, (value) => value);
  const cloudUsage = useMobileCloudUsage(service);
  const modelsSummary = useAccountModelsSummary(service, computers);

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

  function handleHardwareBack(): boolean {
    if (subpage === "device-confirm") {
      setSubpage("account");
      return true;
    }
    if (subpage !== undefined) {
      setSubpage(undefined);
      return true;
    }
    return false;
  }

  const subpageStack: readonly SettingsSubpage[] =
    subpage === undefined
      ? []
      : subpage === "device-confirm"
        ? ["account", "device-confirm"]
        : [subpage];

  return (
    <ScreenModal
      screenId="settings-modal"
      presentation="pageSheet"
      contentStyle={surfaceStyle}
      gestureEnabled={platform === "ios"}
      onDismiss={onDone}
      onHardwareBack={handleHardwareBack}
    >
      <ScreenStack style={[styles.screen, surfaceStyle]}>
        <ScreenStackItem
          key="page"
          screenId="page"
          activityState={2}
          style={StyleSheet.absoluteFill}
          contentStyle={surfaceStyle}
          headerConfig={rootHeaderConfig}
          gestureEnabled={false}
          fullScreenSwipeEnabled={false}
        >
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
                sub={accountSubtitle(account.email, signInProvider, service)}
                leading={<AccountBadge />}
                chevron
                accessibilityRole="button"
                onPress={() => {
                  if (onSignOut || onDeleteAccount) setSubpage("account");
                  else onOpenAccount?.();
                }}
                testID="settings-account"
              />
              <SettingsRow
                label="Plan"
                value={cloudUsage.planLabel}
                leading={<RowIcon name="star-outline" tone="accent" />}
                chevron
                accessibilityRole="button"
                accessibilityLabel={`Plan, ${cloudUsage.planLabel}`}
                onPress={() => setSubpage("plan")}
                testID="settings-plan"
              />
              <SettingsRow
                label="Models"
                value={modelsSummary}
                leading={<RowIcon name="sparkles-outline" tone="subtle" />}
                chevron
                accessibilityRole="button"
                accessibilityLabel={`Models, ${modelsSummary}`}
                onPress={() => setSubpage("models")}
                testID="settings-models-row"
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
                value={formatKeyBarSummary(keyBarPageIds)}
                chevron
                accessibilityRole="button"
                accessibilityLabel={`Key bar, ${formatKeyBarSummary(keyBarPageIds)}`}
                onPress={() => setSubpage("key-bar")}
                testID="settings-key-bar-row"
              />
              <SettingsRow
                label="Dictation"
                leading={<RowIcon name="mic-outline" tone="danger" />}
                menu={{
                  title: "Dictation",
                  options: dictationOptions(platform),
                  value: dictationMode,
                  onSelect: (value) => dictationModeStore.setState(value),
                  testID: "settings-dictation",
                }}
              />
            </SettingsGroup>
          </FormScrollView>
        </ScreenStackItem>
        {subpageStack.map((page) => (
          <SettingsSubpageItem
            key={page}
            subpage={page}
            service={service}
            account={account}
            computers={computers}
            currentPlan={cloudUsage.usage?.plan ?? "free"}
            surfaceStyle={surfaceStyle}
            onConfirmDevice={() => setSubpage("device-confirm")}
            onOpenTerminal={
              onOpenTerminal
                ? (reference, title) => {
                    onDone();
                    onOpenTerminal(reference, title);
                  }
                : undefined
            }
            onSignOut={onSignOut}
            onDeleteAccount={onDeleteAccount}
            onBack={() =>
              setSubpage((current) => {
                if (page === "device-confirm" && current === "device-confirm") return "account";
                if (current === page) return undefined;
                return current;
              })
            }
            onDone={onDone}
          />
        ))}
      </ScreenStack>
    </ScreenModal>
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
