import { type Accessor, computed, type JSX, Text, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type LayoutShellSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  type SidebarBotsSliceVm,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
  type WindowChromeSliceVm,
} from "sigo-native";

import { hasComputerNotice } from "../computer/computer-format.ts";
import { Scroll } from "../ui/index.ts";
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

export interface SettingsContentProps {
  readonly activeSection: Accessor<DesktopSettingsSection>;
  readonly onSelectSection: (section: DesktopSettingsSection) => void;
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
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  readonly planTag?: Accessor<SettingsPlanTag>;
  readonly pageSlots?: DesktopSettingsPageSlots;
}

/** Shared native Settings pages. The application window owns presentation and navigation. */
export function SettingsContent(props: SettingsContentProps) {
  const activeSection = props.activeSection;
  const selectSection = props.onSelectSection;
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const computerNotice = computed(() => hasComputerNotice(props.computerSnapshot?.()));
  const accountName = computed(() => props.account?.().accountName ?? "");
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
        class="w-[208px] shrink-0 flex-col pb-2 bg-surface-card-dim border-r border-line-hair"
      >
        <View
          class="shrink-0"
          style={{ height: SETTINGS_WINDOW_HEADER_HEIGHT }}
          desktop={{ windowDrag: true }}
        />
        <Scroll class="flex-1">
          <View class="pt-1">{navigation()}</View>
        </Scroll>
      </View>

      <View class="flex-1 min-w-0 flex-col bg-surface-card">
        <View
          testID="desk-settings-header"
          class="shrink-0 flex-row justify-between gap-3 px-6 items-center"
          style={{ height: SETTINGS_WINDOW_HEADER_HEIGHT }}
          desktop={{ windowDrag: true }}
        >
          <Text
            testID="desk-settings-section-title"
            class="flex-1 text-(--text-title) font-semibold text-fg select-none"
          >
            {() => DESKTOP_SETTINGS_SECTION_TITLES[activeSection()]}
          </Text>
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
                      {...(props.windowChrome ? { windowChrome: props.windowChrome } : {})}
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
                      windowOpen={() => props.shortcuts?.().settingsOpen ?? true}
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
