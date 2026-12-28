import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { SidebarSpacesSliceVm } from "sigo-native";

import { makeFixtureSidebarSpaces } from "../../shell/fixture-snapshots.ts";
import { DeskNewTerminalDialog } from "./DeskNewTerminalDialog.tsx";

export const FIXTURE_BOARD = "DeskNewTerminal";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
// `starting` and `failed` need a press on the filled button, `options` one on Options.
export const FIXTURE_STATES = [{ state: "ready" }, { state: "notInstalled" }] as const;

async function readBoot(): Promise<{ theme: "dark" | "light"; state: string }> {
  const theme = (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
  const raw = await Storage.getItem("sigo_fixture_state");
  const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  return { theme, state: typeof parsed["state"] === "string" ? parsed["state"] : "ready" };
}

const boot = await readBoot();
setColorScheme(boot.theme);

const onMini = boot.state === "notInstalled" || boot.state === "failed";
const open = signal(true);
const lastIntent = signal("");
const base = makeFixtureSidebarSpaces();

function computer(
  environmentId: string,
  name: string,
  online: boolean,
  spaces: readonly string[],
): SidebarSpacesSliceVm["computers"][number] {
  const [group] = base.computers;
  const [space] = group?.spaces ?? [];
  if (!group || !space) throw new Error("the shared fixture has one computer with one Space");
  return {
    ...group,
    environmentId,
    name,
    online,
    status: online ? "online" : "offline",
    isSelf: environmentId === "local",
    spaces: spaces.map((displayName) => ({
      ...space,
      environmentId,
      spaceId: `space-${displayName}`,
      displayName,
    })),
  };
}

const sidebarSpaces = signal<SidebarSpacesSliceVm>({
  ...base,
  activeEnvironmentId: onMini ? "mini" : "local",
  activeSpaceId: onMini ? "space-media" : "space-sigo",
  computers: [
    computer("local", "MacBook Pro", true, ["sigo", "edgex-web", "acme-app"]),
    computer("mini", "Mac mini", true, ["explainers", "media"]),
    computer("vps", "vps-tokyo", false, ["service-api", "relay"]),
  ],
});

async function dispatch(intent: Record<string, unknown>): Promise<void> {
  if (boot.state === "failed") {
    throw new Error("The folder of media is no longer on Mac mini. Choose another place.");
  }
  lastIntent.set(JSON.stringify(intent));
  if (boot.state === "starting") await new Promise<void>(() => {});
}

function FixtureApp() {
  return (
    <Window id="fixture" title="DeskNewTerminal Fixture" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <Text testID="fixture-intent">{`intent:${lastIntent()}`}</Text>
        <DeskNewTerminalDialog
          open={open}
          onOpenChange={(next) => open.set(next)}
          sidebarSpaces={sidebarSpaces}
          availability={async () => ({
            claude: "available",
            codex: boot.state === "notInstalled" ? "missing" : "available",
            opencode: "available",
            antigravity: "available",
            pi: "available",
          })}
          onDispatch={dispatch}
        />
      </View>
    </Window>
  );
}

mount(FixtureApp);
