import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LayoutShellSnapshot, ScratchSnapshot, SidebarSpacesSliceVm } from "sigo-native";

import {
  makeFixtureLayoutSnapshot,
  makeFixtureScratchSnapshot,
} from "../../shell/fixture-snapshots.ts";
import { ScratchSpaceChooser } from "./ScratchSpaceChooser.tsx";

export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;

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

const scratch = signal<ScratchSnapshot>(
  makeFixtureScratchSnapshot({
    phase: "needs_space",
    open: false,
    availability: { canOpen: false, foregroundBusy: false, hasLiveSession: false },
    disabledReason: "no_root",
    root: "",
    name: "",
    heading: "Scratch",
  }),
);
const layout = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot(theme, false, true));
const sidebarSpaces = signal<SidebarSpacesSliceVm>({
  signedIn: true,
  activeEnvironmentId: "local",
  activeCoreId: "core-fixture",
  activeSpaceId: "space-1",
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
      latencyMs: null,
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
          spaceId: "space-1",
          displayName: "sigo",
          worktree: {
            nested: false,
            isDefaultBranch: true,
            linked: false,
          },
          parentSpaceId: null,
          branch: "main",
          behind: 0,
          highestAgentState: null,
          tabCount: 1,
          terminals: [],
          active: true,
          folder: "/Users/dev/sigo",
          checkoutPath: "/Users/dev/sigo",
          isRemoteMachine: false,
          machineName: null,
          online: true,
        },
        {
          environmentId: "local",
          coreId: "core-fixture",
          spaceId: "space-2",
          displayName: "payments",
          worktree: {
            nested: false,
            isDefaultBranch: false,
            linked: false,
          },
          parentSpaceId: null,
          branch: "feat/scratch",
          behind: 0,
          highestAgentState: null,
          tabCount: 1,
          terminals: [],
          active: false,
          folder: "/Users/dev/payments",
          checkoutPath: "/Users/dev/payments",
          isRemoteMachine: false,
          machineName: null,
          online: true,
        },
      ],
      remoteMachines: [],
    },
  ],
});
const lastAction = signal("");
let failing = true;

function FixtureApp() {
  return (
    <Window id={FIXTURE_WINDOW_ID} title="Scratch Space Chooser" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <View class="flex-row gap-2 p-2">
          <Text testID="chooser-last-action">{lastAction}</Text>
          <View
            testID="chooser-make-offline"
            role="button"
            onPress={() =>
              scratch.set({
                ...scratch(),
                phase: "hidden",
                disabledReason: "offline",
              })
            }
          >
            <Text>Offline</Text>
          </View>
          <View
            testID="chooser-make-empty"
            role="button"
            onPress={() => {
              layout.set({ ...layout(), spaces: [] });
              sidebarSpaces.set({ ...sidebarSpaces(), computers: [] });
              scratch.set({
                ...scratch(),
                phase: "hidden",
                disabledReason: "no_root",
              });
            }}
          >
            <Text>Empty</Text>
          </View>
          <View
            testID="chooser-reopen"
            role="button"
            onPress={() =>
              scratch.set({
                ...scratch(),
                phase: "needs_space",
                disabledReason: scratch().disabledReason || "no_root",
              })
            }
          >
            <Text>Reopen</Text>
          </View>
        </View>
        <ScratchSpaceChooser
          scratch={scratch}
          layout={layout}
          sidebarSpaces={sidebarSpaces}
          onCancel={() => {
            lastAction.set("cancel");
            scratch.set({ ...scratch(), phase: "hidden", disabledReason: "" });
          }}
          onOpenForSpace={async (spaceId) => {
            if (failing) {
              failing = false;
              throw new Error("Could not reach the Space. Try again.");
            }
            lastAction.set(`open:${spaceId}`);
            scratch.set({ ...scratch(), phase: "opening", disabledReason: "" });
          }}
        />
      </View>
    </Window>
  );
}

mount(FixtureApp);
