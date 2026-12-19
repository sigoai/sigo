import { type Accessor, computed, effect, type JSX, signal, Text, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type LayoutShellSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  type SidebarBotsSliceVm,
  SigoShortcuts,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { Dialog, IconButton, Scroll } from "../ui/index.ts";
import { AccessTokensSettingsPage } from "./AccessTokensSettingsPage.tsx";
import { AccountDevicesSettingsPage } from "./AccountSettingsPage.tsx";
import { DeskSettingsNav, type SettingsPlanTag } from "./DeskSettingsNav.tsx";
import {
  AppearanceSettingsPage,
  GeneralSettingsPage,
  ShortcutsSettingsPage,
  TerminalSettingsPage,
  ThisComputerSettingsPage,
  UpdatesSettingsPage,
  type ThemeChoice,
} from "./LocalSettingsPages.tsx";
import { ModelsSettingsPage } from "./ModelsSettingsPage.tsx";
import { PlanAndUsageSettingsPage } from "./PlanAndUsageSettingsPage.tsx";
import {
  DESKTOP_SETTINGS_SECTION_TITLES,
  type DesktopSettingsSection,
  normalizeDesktopSettingsSection,
} from "./settings-sections.ts";

/**
 * Extension slots for Stage 5 (`SIGO-1120`) account Settings pages (`Plan and usage`, `Models`,
 * `Personal access tokens`). Each slot renders inside the scrollable 720px right-column body.
 */
export interface DesktopSettingsPageSlots {
  readonly plan?: () => JSX.Element;
  readonly models?: () => JSX.Element;
  readonly tokens?: () => JSX.Element;
}

export interface SettingsDialogProps {
  readonly open: Accessor<boolean>;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialSection?: Accessor<DesktopSettingsSection> | DesktopSettingsSection;
  readonly restorePaneId?: Accessor<string>;
  readonly theme: Accessor<"dark" | "light">;
  readonly onThemeChange?: (choice: ThemeChoice) => void;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly planTag?: Accessor<SettingsPlanTag>;
  readonly pageSlots?: DesktopSettingsPageSlots;
}

/**
 * Native 960x680 modal Settings dialog (`DeskSettingsNav.dc.html`, Decisions 0039 & 0158,
 * `DU-014`, `SIGO-1119`).
 *
 * Fully native NSH UI: never creates, loads, or moves `sigo.webview`, so active Web tabs in the
 * main stage remain untouched underneath. All changes apply immediately with no Save button.
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const resolveInitial = () => {
    const raw =
      typeof props.initialSection === "function" ? props.initialSection() : props.initialSection;
    return normalizeDesktopSettingsSection(raw, signedIn());
  };

  const activeSection = signal<DesktopSettingsSection>(resolveInitial());

  // Sync active section whenever a deep-link or shortcut opens a specific Settings section.
  let lastShortcutSection = "";
  effect(() => {
    const requested = props.shortcuts?.().settingsSection ?? "";
    if (!requested || requested === lastShortcutSection) return;
    lastShortcutSection = requested;
    activeSection.set(normalizeDesktopSettingsSection(requested, signedIn()));
  });

  // If user signs out while on Personal access tokens, move to Account and devices.
  effect(() => {
    if (!signedIn() && activeSection() === "tokens") {
      activeSection.set("account");
    }
  });

  const computerNotice = computed(() => {
    const snap = props.computerSnapshot?.();
    if (!snap) return false;
    return snap.degradedCount > 0 || Boolean(snap.startupFailureCode);
  });

  const accountName = computed(() => props.account?.().accountName ?? "");

  function selectSection(next: DesktopSettingsSection) {
    activeSection.set(next);
    if (props.shortcuts) {
      void SigoShortcuts.setSettingsState(true, next).catch(() => {
        // Non-fatal in standalone fixtures without shortcuts service.
      });
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    props.onOpenChange(nextOpen);
    if (!nextOpen) {
      if (props.shortcuts) {
        void SigoShortcuts.setSettingsState(false, "").catch(() => {
          // Non-fatal in standalone fixtures.
        });
      }
      const paneId = props.restorePaneId?.() ?? "";
      if (paneId) {
        void SigoShortcuts.focusTerminalPane(paneId).catch(() => {
          // Non-fatal when no terminal pane was focused before opening Settings.
        });
      }
    }
  }

  return (
    <Dialog
      open={props.open()}
      onOpenChange={(event) => handleOpenChange(event.open)}
      size="settings"
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel="Settings"
      testID="desk-settings-dialog"
      class="p-0 overflow-hidden bg-surface-ground rounded-(--radius-panel)"
    >
      <View class="flex-1 flex-row bg-surface-ground overflow-hidden">
        <View
          testID="desk-settings-sidebar"
          class="w-[208px] shrink-0 flex-col gap-3 py-4 bg-surface-card-dim border-r border-line-hair"
        >
          <Text
            testID="desk-settings-dialog-title"
            class="px-[18px] text-(--text-body-lg) font-semibold text-fg select-none"
          >
            Settings
          </Text>
          <DeskSettingsNav
            activeSection={activeSection}
            onSelectSection={selectSection}
            signedIn={signedIn}
            accountName={accountName}
            computerNotice={computerNotice}
            {...(props.planTag ? { planTag: props.planTag } : {})}
          />
        </View>

        <View class="flex-1 min-w-0 flex-col bg-surface-ground">
          <View
            testID="desk-settings-header"
            class="h-[48px] shrink-0 flex-row items-center justify-between gap-3 pl-8 pr-3 border-b border-line-hair"
          >
            <Text
              testID="desk-settings-section-title"
              class="flex-1 text-(--text-title) font-semibold text-fg select-none"
            >
              {() => DESKTOP_SETTINGS_SECTION_TITLES[activeSection()]}
            </Text>
            <IconButton
              testID="desk-settings-dialog-close"
              icon="x"
              size="sm"
              variant="ghost"
              accessibilityLabel="Close settings"
              onPress={() => handleOpenChange(false)}
            />
          </View>

          <Scroll testID="desk-settings-dialog-scroll" class="flex-1">
            <View class="w-full max-w-[720px] mx-auto px-8 pt-4 pb-8 flex-col">
              {() => {
                const section = activeSection();
                switch (section) {
                  case "general":
                    return (
                      <GeneralSettingsPage
                        {...(props.computerSnapshot
                          ? { computerSnapshot: props.computerSnapshot }
                          : {})}
                        onNavigateSection={(target) => selectSection(target)}
                      />
                    );
                  case "appearance":
                    return (
                      <AppearanceSettingsPage
                        theme={props.theme}
                        {...(props.webSurface ? { webSurface: props.webSurface } : {})}
                        {...(props.layout ? { layout: props.layout } : {})}
                        {...(props.onThemeChange ? { onThemeChange: props.onThemeChange } : {})}
                      />
                    );
                  case "shortcuts":
                    return (
                      <ShortcutsSettingsPage
                        theme={props.theme}
                        {...(props.shortcuts ? { shortcuts: props.shortcuts } : {})}
                      />
                    );
                  case "terminal":
                    return <TerminalSettingsPage snapshot={props.snapshot} theme={props.theme} />;
                  case "computer":
                    return (
                      <ThisComputerSettingsPage
                        theme={props.theme}
                        {...(props.computerSnapshot
                          ? { computerSnapshot: props.computerSnapshot }
                          : {})}
                      />
                    );
                  case "updates":
                    return (
                      <UpdatesSettingsPage
                        theme={props.theme}
                        {...(props.updaterSnapshot
                          ? { updaterSnapshot: props.updaterSnapshot }
                          : {})}
                      />
                    );
                  case "account":
                    return (
                      <AccountDevicesSettingsPage
                        theme={props.theme}
                        {...(props.account ? { account: props.account } : {})}
                        {...(props.computers ? { computers: props.computers } : {})}
                      />
                    );
                  case "plan":
                    return props.pageSlots?.plan ? (
                      props.pageSlots.plan()
                    ) : (
                      <PlanAndUsageSettingsPage
                        {...(props.account ? { account: props.account } : {})}
                        {...(props.sidebarBots ? { sidebarBots: props.sidebarBots } : {})}
                        onNavigateSection={(target) => selectSection(target)}
                      />
                    );
                  case "models":
                    return props.pageSlots?.models ? (
                      props.pageSlots.models()
                    ) : (
                      <ModelsSettingsPage
                        {...(props.account ? { account: props.account } : {})}
                        {...(props.computers ? { computers: props.computers } : {})}
                        {...(props.sidebarBots ? { sidebarBots: props.sidebarBots } : {})}
                        onNavigateSection={(target) => selectSection(target)}
                      />
                    );
                  case "tokens":
                    return props.pageSlots?.tokens ? (
                      props.pageSlots.tokens()
                    ) : (
                      <AccessTokensSettingsPage
                        {...(props.account ? { account: props.account } : {})}
                        onNavigateSection={(target) => selectSection(target)}
                      />
                    );
                }
              }}
            </View>
          </Scroll>
        </View>
      </View>
    </Dialog>
  );
}
