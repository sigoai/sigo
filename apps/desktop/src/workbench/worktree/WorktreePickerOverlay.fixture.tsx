import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LayoutShellSnapshot } from "sigo-native";

import { makeFixtureLayoutSnapshot } from "../../shell/fixture-snapshots.ts";
import { WorktreePickerOverlay } from "./WorktreePickerOverlay.tsx";

export const FIXTURE_BOARD = "DeskWorktrees";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{ mode: "new" }, { mode: "open" }] as const;

async function readBoot(): Promise<{ theme: "dark" | "light"; mode: "new" | "open" }> {
  try {
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const rawState = await Storage.getItem("sigo_fixture_state");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = rawState ? (JSON.parse(rawState) as Record<string, unknown>) : {};
    const mode = parsed["mode"] === "open" ? "open" : "new";
    return { theme, mode };
  } catch {
    return { theme: "dark", mode: "new" };
  }
}

const boot = await readBoot();
setColorScheme(boot.theme);

const base = makeFixtureLayoutSnapshot(boot.theme, false, false, true);
const layout = signal<LayoutShellSnapshot>({
  ...base,
  worktreePicker: {
    open: true,
    mode: boot.mode,
    loading: false,
    query: "",
    error: "",
    sourceCommonDir: "/Users/dev/Code/sigo/.git",
    sourceCheckout: "/Users/dev/Code/sigo",
    entries: [
      {
        path: "/Users/dev/Code/sigo",
        branch: "main",
        head: "abc1234",
        spaceId: "sp-1",
        spaceName: "sigo",
        isMain: true,
      },
      {
        path: "/Users/dev/Code/sigo.worktrees/feature+inbox",
        branch: "feature/inbox",
        head: "def5678",
        spaceId: "sp-2",
        spaceName: "Inbox",
        isMain: false,
      },
      {
        path: "/Users/dev/Code/sigo.worktrees/audit",
        branch: "",
        head: "d4e17c1",
        spaceId: "",
        spaceName: "",
        isMain: false,
      },
    ],
  },
});

function FixtureApp() {
  return (
    <Window id="fixture" title="DeskWorktrees Fixture" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <WorktreePickerOverlay layout={layout} />
      </View>
    </Window>
  );
}

mount(FixtureApp);
