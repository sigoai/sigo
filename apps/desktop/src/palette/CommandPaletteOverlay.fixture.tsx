import { mount, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import {
  type LayoutShellSnapshot,
  type ShellSnapshot,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  SigoShortcuts,
  type WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import {
  fixtureShellSignals,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureWindowChrome,
} from "../shell/fixture-snapshots.ts";
import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
import { buildDeskPaletteFixtureScene } from "./palette-fixture-data.ts";
import { DESK_PALETTE_VIEWS, type DeskPaletteViewId } from "./palette-types.ts";

/**
 * Screenshot & interactive fixture for all 12 `DeskPalette.dc.html` views (`DU-010`, `SIGO-1109`).
 */
export const FIXTURE_BOARD = "DeskPalette";
export const FIXTURE_WINDOW_ID = "desk-palette";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { view: "empty" },
  { view: "results" },
  { view: "spaces" },
  { view: "spaces-switching" },
  { view: "actions" },
  { view: "inside" },
  { view: "pane-name" },
  { view: "pane-commands" },
  { view: "labels-mixed" },
  { view: "labels-similar" },
  { view: "labels-long" },
  { view: "labels-empty" },
] as const;

function parseView(raw: unknown): DeskPaletteViewId {
  if (typeof raw === "string") {
    for (const v of DESK_PALETTE_VIEWS) {
      if (v === raw) return v;
    }
  }
  return "empty";
}

async function readBoot() {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    if (!raw) return { view: "empty" as DeskPaletteViewId, theme };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return { view: parseView(parsed["view"]), theme };
  } catch {
    return { view: "empty" as DeskPaletteViewId, theme: "dark" as const };
  }
}

const boot = await readBoot();
const scene = buildDeskPaletteFixtureScene(boot.view);

const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const windowChrome = signal<WindowChromeSliceVm>(makeFixtureWindowChrome(boot.theme));
const layoutSnap = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot(boot.theme, false, true));
const sidebarSpaces = signal<SidebarSpacesSliceVm>({
  signedIn: true,
  activeEnvironmentId: "local",
  activeCoreId: "core-fixture",
  activeSpaceId: "sp-sigo",
  shownEnvironmentId: null,
  computers: [
    {
      environmentId: "local",
      name: "MacBook Pro",
      isSelf: true,
      status: "online",
      online: true,
      serviceOnline: true,
      lastSeenAtMs: null,
      latencyMs: 4,
      statusMessage: "",
      permissions: {
        canCreate: true,
        canRemove: false,
      },
      freshness: "fresh",
      spaces: [
        {
          environmentId: "local",
          coreId: "core-fixture",
          spaceId: "sp-sigo",
          displayName: "sigo",
          worktree: {
            nested: false,
            isDefaultBranch: true,
            linked: false,
          },
          parentSpaceId: null,
          branch: "main",
          behind: null,
          highestAgentState: "Needs you",
          tabCount: 2,
          terminals: [],
          active: true,
          folder: "~/repos/sigo",
          checkoutPath: "~/repos/sigo",
          isRemoteMachine: false,
          machineName: null,
          online: true,
        },
      ],
      remoteMachines: [],
    },
  ],
});
const sidebarInbox = signal<SidebarInboxSliceVm>({
  connected: true,
  problem: null,
  inboxCollapsed: false,
  needsYouCount: 0,
  hasFallback: false,
  fallback: [],
  groups: [],
  entries: [],
  approvals: [],
  handoff: null,
});
const shortcutsSnap = await SigoShortcuts.snapshot();

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="DeskPalette Fixture"
    defaultSize={{ width: 1440, height: 900 }}
  >
    {() => (
      <DesktopShell
        snapshot={fixtureShellSignals(shellSnap)}
        windowChrome={windowChrome}
        sidebarSpaces={sidebarSpaces}
        sidebarInbox={sidebarInbox}
        layout={layoutSnap}
        shortcuts={shortcutsSnap}
        slots={{
          overlays: {
            commandPalette: () => (
              <CommandPaletteOverlay
                shortcuts={shortcutsSnap}
                layout={layoutSnap}
                fixtureOpen
                fixtureQuery={scene.query}
                fixtureProjection={scene.projection}
                fixtureActionsOpen={scene.actionsOpen}
                fixtureActions={scene.actions}
                fixtureActiveId={scene.activeId}
                fixtureQuickSwitchPhase={scene.quickSwitchPhase}
              />
            ),
          },
        }}
      />
    )}
  </Window>
));
