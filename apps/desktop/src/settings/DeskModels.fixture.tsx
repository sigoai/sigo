import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../shell/fixture-snapshots.ts";
import { ModelsSettingsPage, SettingsDialog } from "./index.ts";
import {
  makeModelsFixtureEntries,
  makeSettingsAccountSnap,
  makeSettingsSidebarBots,
} from "./settings-account-fixture-data.ts";

export const FIXTURE_BOARD = "DeskModels";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", view: "empty" },
  { platform: "desktop", view: "connected" },
  { platform: "desktop", view: "attention" },
  { platform: "desktop", view: "loading" },
  { platform: "desktop", view: "error" },
] as const;

async function readBoot() {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const view = typeof parsed["view"] === "string" ? parsed["view"] : "connected";
    return { view, theme };
  } catch {
    return { view: "connected", theme: "dark" as const };
  }
}

const boot = await readBoot();
const open = signal(true);
const theme = signal<"dark" | "light">(boot.theme);
const shellSnap = signal(makeFixtureShellSnapshot(true));
const layoutSnap = signal(makeFixtureLayoutSnapshot(boot.theme, false, false, true));
const computerSnap = signal(makeFixtureComputerSnapshot("connected"));
const accountSnap = signal(makeSettingsAccountSnap(true));
const botsSnap = signal(makeSettingsSidebarBots());

const isLoading = boot.view === "loading";
const isError = boot.view === "error";
const entries =
  boot.view === "empty" || boot.view === "connected" || boot.view === "attention"
    ? makeModelsFixtureEntries(boot.view)
    : undefined;

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskModels Fixture">
    {() => (
      <View class="relative flex-1 bg-surface-ground">
        <SettingsDialog
          open={open}
          onOpenChange={(next) => open.set(next)}
          initialSection="models"
          theme={theme}
          snapshot={shellSnap}
          layout={layoutSnap}
          account={accountSnap}
          computerSnapshot={computerSnap}
          sidebarBots={botsSnap}
          pageSlots={{
            models: () => (
              <ModelsSettingsPage
                account={accountSnap}
                sidebarBots={botsSnap}
                {...(entries ? { initialEntries: () => entries } : {})}
                initialLoading={() => isLoading}
                initialError={() => (isError ? "Check that it is online, then try again." : "")}
              />
            ),
          }}
        />
      </View>
    )}
  </Window>
));
