import { type Accessor, computed, type JSX, type NotificationPermission, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type LayoutShellSnapshot,
  type ShortcutsSnapshot,
  type SidebarBotsSliceVm,
  type UpdaterSnapshot,
  type WaitingSliceVm,
  type WebSurfaceSnapshot,
  type WindowChromeSliceVm,
} from "sigo-native";

import { hasComputerNotice } from "../computer/computer-format.ts";
import type { ShellSignals } from "../shell/shell-signals.ts";
import { KeyboardPageMenu, KeyboardSettingsView } from "../shortcuts/index.ts";
import { TerminalKeySettings } from "../terminal/index.ts";
import { AccessTokensSettingsPage } from "./AccessTokensSettingsPage.tsx";
import { AccountSettingsPage } from "./AccountSettingsPage.tsx";
import { AddPhonePage } from "./AddPhonePage.tsx";
import { AppearanceSettingsPage, type ThemeChoice } from "./AppearanceSettingsPage.tsx";
import { ConnectorsSettingsPage } from "./ConnectorsSettingsPage.tsx";
import { DeskSettingsNav } from "./DeskSettingsNav.tsx";
import { DevicesSettingsPage } from "./DevicesSettingsPage.tsx";
import { GeneralSettingsPage } from "./GeneralSettingsPage.tsx";
import { ModelsSettingsPage } from "./ModelsSettingsPage.tsx";
import { PlanAndUsageSettingsPage } from "./PlanAndUsageSettingsPage.tsx";
import {
  DESKTOP_SETTINGS_SECTION_TITLES,
  type DesktopSettingsSection,
} from "./settings-sections.ts";
import { SETTINGS_WINDOW_HEADER_HEIGHT, SettingsPageFrame } from "./SettingsPageFrame.tsx";

export interface SettingsContentProps {
  readonly activeSection: Accessor<DesktopSettingsSection>;
  readonly onSelectSection: (section: DesktopSettingsSection) => void;
  readonly theme: Accessor<"dark" | "light">;
  readonly onThemeChange?: (choice: ThemeChoice) => void;
  readonly snapshot: ShellSignals;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  /** Everything that waits for the person. */
  readonly waiting?: Accessor<WaitingSliceVm>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  /** Fixtures name a permission. The app asks macOS. */
  readonly notificationPermission?: Accessor<NotificationPermission>;
  /** Fixtures draw a page from their own data. */
  readonly pageSlots?: Partial<Record<DesktopSettingsSection, () => JSX.Element>>;
}

/** Shared native Settings pages. The application window owns presentation and navigation. */
export function SettingsContent(props: SettingsContentProps) {
  const activeSection = props.activeSection;
  const selectSection = props.onSelectSection;
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const computerNotice = computed(() => hasComputerNotice(props.computerSnapshot?.()));
  const accountName = computed(() => props.account?.().accountName ?? "");
  const windowOpen = () => props.shortcuts?.().dialogs.settingsOpen ?? true;

  return (
    <View testID="desk-settings-content" class="flex-1 flex-row bg-surface-pane overflow-hidden">
      <View
        testID="desk-settings-sidebar"
        class="w-[172px] shrink-0 flex-col pl-2.5 pr-[9px] pb-3.5 border-r border-line"
      >
        <View
          class="shrink-0"
          style={{ height: SETTINGS_WINDOW_HEADER_HEIGHT }}
          desktop={{ windowDrag: true }}
        />
        <DeskSettingsNav
          activeSection={activeSection}
          onSelectSection={selectSection}
          signedIn={signedIn}
          accountName={accountName}
          computerNotice={computerNotice}
        />
      </View>

      {() => {
        const section = activeSection();
        return props.pageSlots?.[section]?.() ?? page(section);
      }}
    </View>
  );

  function page(section: DesktopSettingsSection) {
    const title = DESKTOP_SETTINGS_SECTION_TITLES[section];
    switch (section) {
      // These have a page inside, or belong to one, so they draw their own header.
      case "models":
        return (
          <ModelsSettingsPage
            {...(props.computers ? { computers: props.computers } : {})}
            {...(props.sidebarBots ? { sidebarBots: props.sidebarBots } : {})}
          />
        );
      case "connectors":
        return (
          <ConnectorsSettingsPage
            {...(props.account ? { account: props.account } : {})}
            {...(props.computers ? { computers: props.computers } : {})}
            {...(props.sidebarBots ? { sidebarBots: props.sidebarBots } : {})}
            {...(props.webSurface ? { webSurface: props.webSurface } : {})}
            onNavigateSection={(target) => selectSection(target)}
          />
        );
      case "plan":
        return (
          <PlanAndUsageSettingsPage
            {...(props.account ? { account: props.account } : {})}
            onNavigateSection={(target) => selectSection(target)}
          />
        );
      case "tokens":
        return (
          <AccessTokensSettingsPage
            {...(props.account ? { account: props.account } : {})}
            onNavigateSection={(target) => selectSection(target)}
          />
        );
      case "general":
        return (
          <SettingsPageFrame title={title}>
            <GeneralSettingsPage
              {...(props.computerSnapshot ? { computerSnapshot: props.computerSnapshot } : {})}
              {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
              {...(props.notificationPermission
                ? { notificationPermission: props.notificationPermission }
                : {})}
            />
          </SettingsPageFrame>
        );
      case "appearance":
        return (
          <SettingsPageFrame title={title}>
            <AppearanceSettingsPage
              theme={props.theme}
              snapshot={props.snapshot}
              {...(props.webSurface ? { webSurface: props.webSurface } : {})}
              {...(props.windowChrome ? { windowChrome: props.windowChrome } : {})}
              {...(props.onThemeChange ? { onThemeChange: props.onThemeChange } : {})}
            />
          </SettingsPageFrame>
        );
      case "keyboard":
        return (
          <SettingsPageFrame
            title={title}
            action={props.shortcuts ? <KeyboardPageMenu shortcuts={props.shortcuts} /> : null}
          >
            <View testID="desk-settings-page-keyboard" class="flex-col gap-[26px]">
              <TerminalKeySettings snapshot={props.snapshot} />
              {props.shortcuts ? <KeyboardSettingsView shortcuts={props.shortcuts} /> : null}
            </View>
          </SettingsPageFrame>
        );
      case "account":
        return (
          <AccountSettingsPage
            windowOpen={windowOpen}
            {...(props.account ? { account: props.account } : {})}
            {...(props.computers ? { computers: props.computers } : {})}
            onNavigateSection={(target) => selectSection(target)}
          />
        );
      case "devices":
        return (
          <DevicesSettingsPage
            windowOpen={windowOpen}
            {...(props.waiting ? { waiting: props.waiting } : {})}
            {...(props.computers ? { computers: props.computers } : {})}
            onNavigateSection={(target) => selectSection(target)}
          />
        );
      case "add-phone":
        return (
          <AddPhonePage
            windowOpen={windowOpen}
            {...(props.account ? { account: props.account } : {})}
            onNavigateSection={(target) => selectSection(target)}
          />
        );
    }
  }
}
