import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  LayoutShellSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import {
  fixtureShellSignals,
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
  makeFixtureWindowChrome,
} from "../shell/fixture-snapshots.ts";

/**
 * Screenshot fixture for `MainInboxPins` (`docs/design/MainInboxPins.dc.html`, SIGO-1105).
 */
export const FIXTURE_BOARD = "MainInboxPins";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{ pins: "pinned" }, { pins: "menu" }] as const;

const NOW_MS = 1_750_000_000_000;

interface BootState {
  readonly pins: "pinned" | "menu";
  readonly theme: "dark" | "light";
}

async function readBootState(): Promise<BootState> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) return { pins: "pinned", theme };
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    return {
      pins: parsed["pins"] === "menu" ? "menu" : "pinned",
      theme,
    };
  } catch {
    // Fall back to default pinned state when storage is absent or malformed.
    return { pins: "pinned", theme: "dark" };
  }
}

function makePinnedInboxSlice(): SidebarInboxSliceVm {
  return {
    connected: true,
    problem: null,
    inboxCollapsed: false,
    needsYouCount: 2,
    hasFallback: false,
    fallback: [],
    groups: [
      { label: "Pinned", count: 1, collapsed: false },
      { label: "Needs you", count: 1, collapsed: false },
      { label: "Done", count: 1, collapsed: false },
      { label: "In progress", count: 2, collapsed: false },
      { label: "Idle", count: 1, collapsed: false },
    ],
    entries: [
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-pin-1",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "Pinned",
        state: "Needs you",
        title: "SIGO-13 wrap-up",
        agent: "claude",
        kind: "question",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: true,
        attention: {
          muted: false,
          snoozed: false,
          pinned: true,
        },
        since: NOW_MS - 4 * 60_000,
        turn: 2,
        request: null,
        permission: null,
        loan: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-needs-2",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "Needs you",
        state: "Needs you",
        title: "Computer slowdown check",
        agent: "antigravity",
        kind: "question",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: true,
        attention: {
          muted: false,
          snoozed: false,
          pinned: false,
        },
        since: NOW_MS - 12 * 60_000,
        turn: 1,
        request: null,
        permission: null,
        loan: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-done-1",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "Done",
        state: "Done",
        title: "Audit terminal shortcuts",
        agent: "claude",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: true,
        attention: {
          muted: false,
          snoozed: false,
          pinned: false,
        },
        since: NOW_MS - 60 * 60_000,
        turn: 1,
        request: null,
        permission: null,
        loan: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-work-1",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "edgex-web",
        group: "In progress",
        state: "In progress",
        title: "Review MR 769",
        agent: "codex",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/edgex-web",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: false,
        attention: {
          muted: false,
          snoozed: false,
          pinned: false,
        },
        since: NOW_MS - 6 * 60_000,
        turn: 1,
        request: null,
        permission: null,
        loan: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-helper-1",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "edgex-web",
        group: "In progress",
        state: "In progress",
        title: "Run e2e regression",
        agent: "codex",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/edgex-web",
        parentCoreId: "core-1",
        parentTerminalId: "t-work-1",
        depth: 1,
        unread: false,
        attention: {
          muted: false,
          snoozed: false,
          pinned: false,
        },
        since: NOW_MS - 2 * 60_000,
        turn: 1,
        request: null,
        permission: null,
        loan: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-idle-1",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "acme",
        group: "Idle",
        state: "Idle",
        title: "Check GitHub Runner",
        agent: "claude",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/acme",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: false,
        attention: {
          muted: false,
          snoozed: false,
          pinned: false,
        },
        since: NOW_MS - 60 * 60_000,
        turn: 1,
        request: null,
        permission: null,
        loan: null,
      },
    ],
    approvals: [],
    handoff: null,
  };
}

const boot = await readBootState();
const windowChrome = signal<WindowChromeSliceVm>(makeFixtureWindowChrome(boot.theme));
const sidebarSpaces = signal<SidebarSpacesSliceVm>(makeFixtureSidebarSpaces());
const sidebarInbox = signal<SidebarInboxSliceVm>(makePinnedInboxSlice());
const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const layoutSnap = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot(boot.theme, false, true));
const computerSnap = signal<ComputerSnapshot>(makeFixtureComputerSnapshot("connected"));
const webSurfaceSnap = signal<WebSurfaceSnapshot>(makeFixtureWebSurface(boot.theme));

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 60, controlsOffset: { x: 18, y: 23 } }}
    defaultSize={{ width: 1440, height: 900 }}
  >
    {() => (
      <DesktopShell
        snapshot={fixtureShellSignals(shellSnap)}
        windowChrome={windowChrome}
        sidebarSpaces={sidebarSpaces}
        sidebarInbox={sidebarInbox}
        layout={layoutSnap}
        computerSnapshot={computerSnap}
        webSurface={webSurfaceSnap}
        slots={{
          mainStage: {
            workbench: () => (
              <View class="flex-1 p-4 bg-surface-pane rounded-(--radius-card) corner-squircle">
                <Text class="text-(--text-body) text-fg">SIGO-13 wrap-up</Text>
              </View>
            ),
          },
        }}
      />
    )}
  </Window>
));
