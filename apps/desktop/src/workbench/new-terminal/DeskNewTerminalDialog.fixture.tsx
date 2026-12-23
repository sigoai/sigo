import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { SidebarSpacesSliceVm } from "sigo-native";

import { makeFixtureLayoutSnapshot } from "../../shell/fixture-snapshots.ts";
import { DeskNewTerminalDialog } from "./DeskNewTerminalDialog.tsx";

export const FIXTURE_BOARD = "DeskNewTerminal";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{}] as const;

async function readTheme(): Promise<"dark" | "light"> {
  try {
    const raw = await Storage.getItem("sigo_fixture_theme");
    return raw === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

const theme = await readTheme();
setColorScheme(theme);

const open = signal(true);
const layout = signal(makeFixtureLayoutSnapshot(theme, false, true));
const sidebarSpaces = signal<SidebarSpacesSliceVm>({
  signedIn: true,
  activeEnvironmentId: "local",
  activeCoreId: "core-fixture",
  activeSpaceId: "space-1",
  computers: [
    {
      environmentId: "local",
      name: "MacBook Pro",
      isSelf: true,
      status: "online",
      online: true,
      serviceOnline: true,
      lastSeenAtMs: null,
      latencyMs: null,
      statusMessage: "",
      canCreate: true,
      canRemove: false,
      freshness: "fresh",
      spaces: [
        {
          environmentId: "local",
          coreId: "core-fixture",
          spaceId: "space-1",
          displayName: "sigo",
          nested: false,
          parentSpaceId: null,
          branch: "feat/sigo-13-component-library",
          isDefaultBranch: false,
          behind: 0,
          linked: false,
          highestAgentState: "In progress",
          tabCount: 1,
          terminals: [],
          active: true,
          folder: "/Users/dev/sigo",
          checkoutPath: "/Users/dev/sigo",
          isRemoteMachine: false,
          machineName: null,
          online: true,
        },
      ],
      remoteMachines: [],
    },
  ],
});

function FixtureApp() {
  return (
    <Window id="fixture" title="DeskNewTerminal Fixture" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <DeskNewTerminalDialog
          open={open}
          onOpenChange={(next) => open.set(next)}
          layout={layout}
          sidebarSpaces={sidebarSpaces}
        />
      </View>
    </Window>
  );
}

mount(FixtureApp);
