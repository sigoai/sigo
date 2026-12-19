import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../shell/fixture-snapshots.ts";
import { PlanAndUsageSettingsPage, SettingsDialog } from "./index.ts";
import {
  makePlanUsageFixture,
  makeSettingsAccountSnap,
  makeSettingsSidebarBots,
} from "./settings-account-fixture-data.ts";

export const FIXTURE_BOARD = "DeskPlanUsage";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", plan: "free" },
  { platform: "desktop", plan: "pro" },
  { platform: "desktop", plan: "max" },
] as const;

async function readBoot() {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const plan = typeof parsed["plan"] === "string" ? parsed["plan"] : "free";
    return { plan, theme };
  } catch {
    return { plan: "free", theme: "dark" as const };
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
const usageData = signal(makePlanUsageFixture(boot.plan));

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskPlanUsage Fixture">
    {() => (
      <View class="relative flex-1 bg-surface-ground">
        <SettingsDialog
          open={open}
          onOpenChange={(next) => open.set(next)}
          initialSection="plan"
          theme={theme}
          snapshot={shellSnap}
          layout={layoutSnap}
          account={accountSnap}
          computerSnapshot={computerSnap}
          sidebarBots={botsSnap}
          planTag={() => (boot.plan === "max" ? "Max" : boot.plan === "pro" ? "Pro" : "Free")}
          pageSlots={{
            plan: () => (
              <PlanAndUsageSettingsPage
                account={accountSnap}
                sidebarBots={botsSnap}
                initialUsage={usageData}
              />
            ),
          }}
        />
      </View>
    )}
  </Window>
));
