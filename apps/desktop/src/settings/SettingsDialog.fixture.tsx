import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  AccountSnapshot,
  CommandIssue,
  ComputerSnapshot,
  ComputersSnapshot,
  LayoutShellSnapshot,
  LoginItemIssue,
  ShellSnapshot,
  ShortcutsSnapshot,
  UpdaterSnapshot,
  WebSurfaceSnapshot,
} from "sigo-native";

import {
  fixtureShellSignals,
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureUpdaterSnapshot,
  makeFixtureWebSurface,
} from "../shell/fixture-snapshots.ts";
import {
  type DesktopSettingsSection,
  normalizeDesktopSettingsSection,
  SettingsContent,
  type ThemeChoice,
} from "./index.ts";

/**
 * Interactive and screenshot fixture for native Settings
 * (`DeskSettingsGeneral.dc.html`, Decisions 0039 & 0158, `DU-014`, SIGO-1119).
 */
export const FIXTURE_BOARD = "DeskSettingsGeneral";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 760, height: 560 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", view: "default" },
  { platform: "desktop", view: "degraded" },
  { platform: "desktop", view: "commandTaken" },
  { platform: "desktop", view: "commandMissing" },
] as const;

const COMMAND_ISSUES: Readonly<Record<string, CommandIssue>> = {
  commandTaken: "occupied",
  commandMissing: "missing",
};

async function readBoot() {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    if (!raw) {
      return {
        section: "general" as DesktopSettingsSection,
        signedIn: true,
        degraded: false,
        loginItemIssue: "none" as const,
        commandIssue: "none" as const,
        theme,
      };
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const signedIn = parsed["signedIn"] !== "false" && parsed["signedIn"] !== false;
    const rawSection = typeof parsed["section"] === "string" ? parsed["section"] : "general";
    return {
      section: normalizeDesktopSettingsSection(rawSection, signedIn),
      signedIn,
      degraded: parsed["view"] === "degraded",
      loginItemIssue: (parsed["loginItemIssue"] ?? "none") as LoginItemIssue,
      commandIssue: COMMAND_ISSUES[String(parsed["view"])] ?? ("none" as const),
      theme,
    };
  } catch {
    return {
      section: "general" as DesktopSettingsSection,
      signedIn: true,
      degraded: false,
      loginItemIssue: "none" as const,
      commandIssue: "none" as const,
      theme: "dark" as const,
    };
  }
}

const boot = await readBoot();
const open = signal(true);
const activeSection = signal(boot.section);
const theme = signal<"dark" | "light">(boot.theme);
const lastThemeChoice = signal<ThemeChoice>(boot.theme);
const webViewCount = signal(1);

const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const layoutSnap = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot(boot.theme, false, true));
const computerSnap = signal<ComputerSnapshot>({
  ...makeFixtureComputerSnapshot("connected"),
  commandIssue: boot.commandIssue,
  login: { ...makeFixtureComputerSnapshot().login, loginItemIssue: boot.loginItemIssue },
  degradedCount: boot.degraded ? 1 : 0,
  degradedSummary: boot.degraded ? "Relay bridge degraded" : "",
  degradedModules: boot.degraded
    ? [
        {
          module: "relay",
          code: "unavailable",
          message: "Relay bridge degraded",
          recoveryAction: "sigo doctor",
        },
      ]
    : [],
});
const webSurfaceSnap = signal<WebSurfaceSnapshot>(makeFixtureWebSurface(boot.theme));
const accountSnap = signal<AccountSnapshot>({
  phase: boot.signedIn ? "signedIn" : "signedOut",
  serviceOrigin: "https://api.sigo.ai",
  serverHost: "api.sigo.ai",
  official: true,
  accountId: boot.signedIn ? "acc-1" : "",
  accountName: boot.signedIn ? "zio-314" : "",
  accountEmail: boot.signedIn ? "zio@sigo.ai" : "",
  provider: boot.signedIn ? "GitHub" : "",
  failureCode: "",
  linkedNoticeServer: "",
  linkedNoticeAccount: "",
  unreachedComputers: [],
  credentialSource: boot.signedIn ? "keychain" : "",
  canManagePersonalAccessTokens: boot.signedIn,
  serviceSwitchError: "",
  relayOrigin: "https://relay.sigo.ai",
  hasCachedJwt: boot.signedIn,
  jwtExpiresAtMs: boot.signedIn ? Date.now() + 3600_000 : 0,
  confirmation: {
    hasPendingConfirmation: false,
    confirmId: 0,
    confirmActionKind: "",
    confirmTitle: "",
    confirmMessage: "",
    confirmTarget: "",
    confirmLabel: "",
    confirmCancelLabel: "",
    confirmDestructive: false,
  },
});
const computersSnap = signal<ComputersSnapshot>({
  signedIn: boot.signedIn,
  listed: true,
  quota: 5,
  activeEnvironmentId: "env-local",
  activeSpaceId: "space-sigo",
  activePaneId: "pane-1",
  activeTerminalId: "term-1",
  navigation: {
    opening: false,
    openingEnvironmentId: "",
    canGoBack: false,
    canGoForward: false,
  },
  removeConfirmEnvironmentId: "",
  removeConfirmName: "",
  settingsOnly: [],
  computers: [
    {
      environmentId: "env-local",
      name: "MacBook Pro",
      isSelf: true,
      development: false,
      status: "online",
      serviceOnline: true,
      generation: "1",
      verificationCode: "",
      pendingExpiresAtMs: 0,
      statusMessage: "",
      actions: { canCreate: true, canRemove: false },
      spaces: [],
      terminalCount: 1,
    },
  ],
  inbox: [],
});
const updaterSnap = signal<UpdaterSnapshot>(makeFixtureUpdaterSnapshot("0.2.0"));
const shortcutsSnap = signal<ShortcutsSnapshot>({
  preferences: { version: 3, host: "desktop", platform: "macos", autoCopy: false, bindings: [] },
  paletteMemory: { version: 1, accountId: "local", visits: [], choices: [] },
  paletteFavorites: { version: 1, accountId: "local", items: [] },
  palette: { open: false, actionsOpen: false },
  dialogs: { settingsOpen: true, scratchOpen: false, newTerminalDialogOpen: false },
  diagnostic: { open: false, focused: false, lastExecutable: false },
  paletteInitialScope: "",
  paletteQuery: "",
  paletteScopeStack: [],
  paletteSelectedId: "",
  paletteQuickSwitchPhase: "idle",
  paletteRestorePaneId: "",
  settingsSection: boot.section,
  settingsRequest: 0,
  newTerminalTargetSpaceId: "",
  diagnosticContext: "terminal-input",
  diagnosticLastChord: "",
  diagnosticLastOwner: "",
  diagnosticLastAction: "",
  menuGeneration: 1,
  menuItems: [],
  keymapRevision: 1,
  registeredBindings: [],
  terminalPassChords: [],
  lastCommandAction: "",
  lastCommandOutcome: "",
  commandDispatchCount: 0,
});

mount(() => (
  <>
    <Window
      id="fixture-controls"
      defaultSize={{ width: 420, height: 160 }}
      title="Settings Fixture Controls"
    >
      {() => (
        <View class="relative flex-1 bg-surface-ground">
          <View class="p-4 flex-row gap-4">
            <Text testID="fixture-theme-readout">{() => `theme:${lastThemeChoice()}`}</Text>
            <Text testID="fixture-webview-count">{() => `webviews:${webViewCount()}`}</Text>
            <View testID="fixture-open-settings" role="button" onPress={() => open.set(true)}>
              <Text>Open Settings</Text>
            </View>
            <View
              testID="fixture-toggle-signed-in"
              role="button"
              onPress={() => {
                const cur = accountSnap();
                const nextSignedIn = cur.phase !== "signedIn";
                accountSnap.set({
                  ...cur,
                  phase: nextSignedIn ? "signedIn" : "signedOut",
                  accountName: nextSignedIn ? "zio-314" : "",
                  canManagePersonalAccessTokens: nextSignedIn,
                });
              }}
            >
              <Text>Toggle Auth</Text>
            </View>
          </View>
        </View>
      )}
    </Window>
    <Window
      id={FIXTURE_WINDOW_ID}
      defaultSize={FIXTURE_SIZE}
      title="Settings"
      open={open()}
      onOpenChange={({ open: next }) => open.set(next)}
    >
      {() => (
        <SettingsContent
          activeSection={activeSection}
          onSelectSection={(section) => activeSection.set(section)}
          theme={theme}
          onThemeChange={(choice) => {
            lastThemeChoice.set(choice);
            if (choice === "light" || choice === "dark") {
              theme.set(choice);
            }
          }}
          snapshot={fixtureShellSignals(shellSnap)}
          layout={layoutSnap}
          account={accountSnap}
          computerSnapshot={computerSnap}
          computers={computersSnap}
          updaterSnapshot={updaterSnap}
          shortcuts={shortcutsSnap}
          webSurface={webSurfaceSnap}
        />
      )}
    </Window>
  </>
));
