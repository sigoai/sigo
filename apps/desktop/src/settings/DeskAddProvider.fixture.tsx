import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  fixtureShellSignals,
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../shell/fixture-snapshots.ts";
import {
  type AddProviderErrorCode,
  AddProviderInlinePanel,
  type AddProviderStep,
  SettingsContent,
} from "./index.ts";
import {
  makeModelsFixtureEntries,
  makeSettingsAccountSnap,
} from "./settings-account-fixture-data.ts";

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

/** The board's own names for a step of the key form. */
const KEYS: Readonly<Record<string, string>> = {
  filled: "sk-ant-api03-fixture-key-000000",
  wrongProvider: "sk-or-v1-fixture-key-000000",
  verifying: "sk-ant-api03-fixture-key-000000",
  failed: "sk-ant-api03-fixture-key-000000",
};

async function readBoot() {
  const raw = await Storage.getItem("sigo_fixture_state");
  const rawTheme = await Storage.getItem("sigo_fixture_theme");
  const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const step = typeof parsed["step"] === "string" ? parsed["step"] : "list";
  return {
    key: KEYS[step] ?? "",
    step: (KEYS[step] && !["verifying", "failed"].includes(step)
      ? "connect"
      : step) as AddProviderStep,
    error: (typeof parsed["error"] === "string"
      ? parsed["error"]
      : "invalidKey") as AddProviderErrorCode,
    theme: rawTheme === "light" ? ("light" as const) : ("dark" as const),
  };
}

const boot = await readBoot();
const theme = signal<"dark" | "light">(boot.theme);
const shellSnap = signal(makeFixtureShellSnapshot(true));
const layoutSnap = signal(makeFixtureLayoutSnapshot(boot.theme, false, true));
const computerSnap = signal(makeFixtureComputerSnapshot("connected"));
const accountSnap = signal(makeSettingsAccountSnap(true));

const [entry, ...others] = makeModelsFixtureEntries("connected");
if (!entry) throw new Error("The connected fixture has a computer");
const saved = ["manage", "replace", "disconnect"].includes(boot.step)
  ? entry.overview?.credentials[0]
  : undefined;

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskAddProvider Fixture">
    {() => (
      <View class="m-auto w-[760px] h-[560px] bg-surface-ground">
        <SettingsContent
          activeSection={() => "models"}
          onSelectSection={() => {}}
          theme={theme}
          snapshot={fixtureShellSignals(shellSnap)}
          layout={layoutSnap}
          account={accountSnap}
          computerSnapshot={computerSnap}
          pageSlots={{
            models: () => (
              <AddProviderInlinePanel
                entry={entry}
                computers={[entry, ...others]}
                initialStep={boot.step}
                initialProviderId={boot.step === "custom" ? "custom" : "anthropic"}
                initialError={boot.error}
                initialKey={boot.key}
                initialModels={boot.step === "custom" ? ["qwen2.5-coder:32b", "llama3.3:70b"] : []}
                {...(saved ? { initialCredential: saved } : {})}
                usedBy={() => ["Iris", "Atlas"]}
                onClose={() => {}}
              />
            ),
          }}
        />
      </View>
    )}
  </Window>
));
