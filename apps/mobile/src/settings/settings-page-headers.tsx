// Settings native page headers and subpage list rows.
import type { TerminalReference } from "@sigo/terminals/contract";
import { StyleSheet } from "react-native";
import { ScreenStackItem } from "react-native-screens";

import { DeleteAccountGroup } from "../account/account-deletion.tsx";
import { DeviceConfirmScreen } from "../account/device-confirm.tsx";
import { SpacesScrollContext } from "../account/spaces-scroll.tsx";
import type { Computer } from "../account/use-computers.ts";
import { useNativeHeaderConfig } from "../page-header/native-header-config.tsx";
import type { PageHeader } from "../page-header/page-header.ts";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { FormScrollView, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { KeyBarSettingsScreen } from "./key-bar-settings-screen.tsx";
import { ModelsScreen } from "./models-screen.tsx";
import { PaywallScreen } from "./paywall-screen.tsx";
import { settingsStyles as styles } from "./settings-styles.ts";

export type SettingsSubpage = "account" | "device-confirm" | "plan" | "models" | "key-bar";

/** Native navigation bar description for the Settings sheet root. */
export function settingsPageHeader(onDone: () => void, scrolled: boolean): PageHeader {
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

export function subpageHeader(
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

export function SettingsSubpageItem({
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
