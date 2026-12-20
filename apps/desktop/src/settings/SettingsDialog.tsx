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

import { hasComputerNotice } from "../computer/computer-format.ts";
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

export const SETTINGS_WINDOW_HEADER_HEIGHT = 52;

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

export interface SettingsContentProps extends Omit<
  SettingsDialogProps,
  "open" | "onOpenChange" | "initialSection" | "restorePaneId"
> {
  readonly activeSection: Accessor<DesktopSettingsSection>;
  readonly onSelectSection: (section: DesktopSettingsSection) => void;
  readonly onClose?: () => void;
}

/**
 * Fixture presentation for the native Settings pages. The app uses SettingsWindow (Decision 0160).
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
      <SettingsContent
        {...props}
        activeSection={activeSection}
        onSelectSection={selectSection}
        onClose={() => handleOpenChange(false)}
      />
    </Dialog>
  );
}

/** Shared native Settings pages. The application window owns presentation and navigation. */
export function SettingsContent(props: SettingsContentProps) {
  const activeSection = props.activeSection;
  const selectSection = props.onSelectSection;
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const computerNotice = computed(() => hasComputerNotice(props.computerSnapshot?.()));
  const accountName = computed(() => props.account?.().accountName ?? "");
  const inWindow = !props.onClose;
  const navigation = () => (
    <DeskSettingsNav
      activeSection={activeSection}
      onSelectSection={selectSection}
      signedIn={signedIn}
      accountName={accountName}
      computerNotice={computerNotice}
      {...(props.planTag ? { planTag: props.planTag } : {})}
    />
  );

  return (
    <View testID="desk-settings-content" class="flex-1 flex-row bg-surface-card overflow-hidden">
      <View
        testID="desk-settings-sidebar"
        class={`w-[208px] shrink-0 flex-col pb-2 bg-surface-card-dim border-r border-line-hair ${inWindow ? "" : "pt-3"}`}
      >
        {inWindow ? (
          <View
            class="shrink-0"
            style={{ height: SETTINGS_WINDOW_HEADER_HEIGHT }}
            desktop={{ windowDrag: true }}
          />
        ) : (
          <Text
            testID="desk-settings-dialog-title"
            class="px-[18px] text-(--text-body-lg) font-semibold text-fg select-none"
          >
            Settings
          </Text>
        )}
        {inWindow ? (
          <Scroll class="flex-1">
            <View class="pt-1">{navigation()}</View>
          </Scroll>
        ) : (
          navigation()
        )}
      </View>

      <View class="flex-1 min-w-0 flex-col bg-surface-card">
        <View
          testID="desk-settings-header"
          class={`shrink-0 flex-row justify-between gap-3 px-6 ${inWindow ? "items-center" : "h-[38px] items-end pt-4"}`}
          style={inWindow ? { height: SETTINGS_WINDOW_HEADER_HEIGHT } : {}}
          desktop={{ windowDrag: inWindow }}
        >
          <Text
            testID="desk-settings-section-title"
            class="flex-1 text-(--text-title) font-semibold text-fg select-none"
          >
            {() => DESKTOP_SETTINGS_SECTION_TITLES[activeSection()]}
          </Text>
          {props.onClose ? (
            <IconButton
              testID="desk-settings-dialog-close"
              icon="x"
              size="sm"
              variant="ghost"
              accessibilityLabel="Close settings"
              onPress={props.onClose}
            />
          ) : null}
        </View>

        <Scroll testID="desk-settings-dialog-scroll" class="flex-1">
          <View class="w-full shrink-0 px-6 pt-3 pb-5 flex-col">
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
                      {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
                      {...(props.computerSnapshot
                        ? { computerSnapshot: props.computerSnapshot }
                        : {})}
                    />
                  );
                case "updates":
                  return (
                    <UpdatesSettingsPage
                      theme={props.theme}
                      {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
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
  );
}
