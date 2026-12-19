import { mount, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { workbenchTokens } from "./tokens.ts";

/**
 * Component-state matrix fixture for `DeskStateEmptyWork` (`docs/design/DeskStateEmptyWork.dc.html`).
 *
 * Captured via `nsh test --target macos` using `app.window("fixture").screenshot()` (see
 * `apps/desktop/scripts/capture-fixtures.mjs`).
 */
export const FIXTURE_BOARD = "DeskStateEmptyWork";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{ kind: "noTerminals" }, { kind: "noCore" }] as const;

type FixtureKind = "noTerminals" | "noCore";

async function readFixtureKind(): Promise<FixtureKind> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return "noTerminals";
    const parsed = JSON.parse(raw) as { kind?: unknown };
    return parsed.kind === "noCore" ? "noCore" : "noTerminals";
  } catch {
    // Fall back to default state when fixture storage is absent or malformed.
    return "noTerminals";
  }
}

async function readFixtureTheme(): Promise<"dark" | "light"> {
  return (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
}

const initialKind = await readFixtureKind();
const initialTheme = await readFixtureTheme();

export function DeskStateEmptyWorkFixture() {
  const kind = initialKind;
  const theme = initialTheme;
  const tokens = workbenchTokens(theme);

  const heading = kind === "noCore" ? "herdr-core not found" : "No terminals yet";
  const body =
    kind === "noCore"
      ? "Sigo looks for the default core at ~/.local/state/herdr/core.sock. Start herdr-core, or choose another core in Settings."
      : "Terminals run on this computer and keep running when you close Sigo.";

  return (
    <Window id={FIXTURE_WINDOW_ID} title="Sigo">
      <View
        testID="desk-state-empty-work-fixture"
        class="flex-1 flex-row"
        style={{ backgroundColor: tokens.surfaceGround }}
      >
        <View
          class="gap-2 p-4"
          style={{
            width: 264,
            backgroundColor: tokens.surfaceGround,
            borderColor: tokens.lineHair,
          }}
        >
          <Text class="text-sm font-semibold" style={{ color: tokens.fg }}>
            Spaces
          </Text>
          <Text class="text-xs" style={{ color: tokens.fgMuted }}>
            This computer
          </Text>
        </View>
        <View
          class="flex-1 items-center justify-center p-8"
          style={{ backgroundColor: tokens.surfacePane }}
        >
          <View class="gap-3 p-6" style={{ width: 420 }}>
            <Text class="text-lg font-semibold" style={{ color: tokens.fg }}>
              {heading}
            </Text>
            <Text class="text-sm" style={{ color: tokens.fgMuted }}>
              {body}
            </Text>
            <View class="flex-row gap-2">
              {kind === "noCore" ? (
                <>
                  <View
                    testID="empty-work-find-again"
                    class="px-3 py-1.5"
                    style={{ backgroundColor: tokens.accent, borderRadius: tokens.rowRadius }}
                  >
                    <Text class="text-sm font-medium" style={{ color: tokens.fg }}>
                      Find again
                    </Text>
                  </View>
                  <View
                    testID="empty-work-choose-core"
                    class="px-3 py-1.5"
                    style={{ backgroundColor: tokens.surfaceCard, borderRadius: tokens.rowRadius }}
                  >
                    <Text class="text-sm font-medium" style={{ color: tokens.fg }}>
                      Choose core in Settings
                    </Text>
                  </View>
                </>
              ) : (
                <View
                  testID="empty-work-new-terminal"
                  class="px-3 py-1.5"
                  style={{ backgroundColor: tokens.accent, borderRadius: tokens.rowRadius }}
                >
                  <Text class="text-sm font-medium" style={{ color: tokens.fg }}>
                    New terminal
                  </Text>
                </View>
              )}
            </View>
          </View>
        </View>
      </View>
    </Window>
  );
}

mount(() => <DeskStateEmptyWorkFixture />);
