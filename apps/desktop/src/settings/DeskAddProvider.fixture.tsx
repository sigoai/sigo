import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../shell/fixture-snapshots.ts";
import {
  type AddProviderErrorCode,
  AddProviderInlinePanel,
  type AddProviderStep,
  SettingsDialog,
} from "./index.ts";
import { makeSettingsAccountSnap } from "./settings-account-fixture-data.ts";

export const FIXTURE_BOARD = "DeskAddProvider";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", step: "list", error: "invalidKey" },
  { platform: "desktop", step: "connect", error: "invalidKey" },
  { platform: "desktop", step: "filled", error: "invalidKey" },
  { platform: "desktop", step: "wrongProvider", error: "invalidKey" },
  { platform: "desktop", step: "verifying", error: "invalidKey" },
  { platform: "desktop", step: "connected", error: "invalidKey" },
  { platform: "desktop", step: "custom", error: "invalidKey" },
  { platform: "desktop", step: "manage", error: "invalidKey" },
  { platform: "desktop", step: "replace", error: "invalidKey" },
  { platform: "desktop", step: "disconnect", error: "invalidKey" },
  { platform: "desktop", step: "failed", error: "invalidKey" },
  { platform: "desktop", step: "failed", error: "outOfCredit" },
  { platform: "desktop", step: "failed", error: "rateLimited" },
  { platform: "desktop", step: "failed", error: "modelUnavailable" },
  { platform: "desktop", step: "failed", error: "toolUnsupported" },
  { platform: "desktop", step: "failed", error: "network" },
] as const;

async function readBoot() {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const step = (typeof parsed["step"] === "string" ? parsed["step"] : "list") as AddProviderStep;
    const error = (
      typeof parsed["error"] === "string" ? parsed["error"] : "invalidKey"
    ) as AddProviderErrorCode;
    return { step, error, theme };
  } catch {
    return {
      step: "list" as AddProviderStep,
      error: "invalidKey" as AddProviderErrorCode,
      theme: "dark" as const,
    };
  }
}

const boot = await readBoot();
const open = signal(true);
const theme = signal<"dark" | "light">(boot.theme);
const shellSnap = signal(makeFixtureShellSnapshot(true));
const layoutSnap = signal(makeFixtureLayoutSnapshot(boot.theme, false, false, true));
const computerSnap = signal(makeFixtureComputerSnapshot("connected"));
const accountSnap = signal(makeSettingsAccountSnap(true));

const sampleCred = {
  id: "cred-ant",
  environmentId: "env-local",
  provider: "anthropic",
  mode: "api_key",
  baseUrl: "https://api.anthropic.com",
  keyLast4: "4f2a",
  status: "working",
  checkedAt: 1_766_200_000_000,
  region: "",
  protocol: "anthropic",
  createdAt: 1_766_100_000_000,
  updatedAt: 1_766_200_000_000,
} as const;

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskAddProvider Fixture">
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
          pageSlots={{
            models: () => (
              <AddProviderInlinePanel
                environmentId="env-local"
                computerName="leendeMacBook-Pro"
                initialStep={boot.step}
                initialProviderId="anthropic"
                initialError={boot.error}
                credential={sampleCred}
                usedByNames={["Iris", "Atlas"]}
                onClose={() => {}}
              />
            ),
          }}
        />
      </View>
    )}
  </Window>
));
