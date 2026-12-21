import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ScratchSnapshot } from "sigo-native";

import {
  makeFixtureScratchSnapshot,
  makeFixtureShellSnapshot,
} from "../../shell/fixture-snapshots.ts";
import { ScratchSheet } from "./ScratchSheet.tsx";

export const FIXTURE_BOARD = "ScratchTerminal";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { scratch: "hidden" },
  { scratch: "open" },
  { scratch: "running-dot" },
  { scratch: "zoomed" },
  { scratch: "with-peek" },
  { scratch: "offline" },
  { scratch: "core-lost" },
] as const;

async function readBoot(): Promise<{ theme: "dark" | "light"; scratch: string }> {
  try {
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const rawState = await Storage.getItem("sigo_fixture_state");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = rawState ? (JSON.parse(rawState) as Record<string, unknown>) : {};
    const scratch = typeof parsed["scratch"] === "string" ? parsed["scratch"] : "open";
    return { theme, scratch };
  } catch {
    return { theme: "dark", scratch: "open" };
  }
}

const boot = await readBoot();
setColorScheme(boot.theme);

const isOpen = ["open", "zoomed", "with-peek", "core-lost"].includes(boot.scratch);
const isZoomed = boot.scratch === "zoomed";
const isCoreLost = boot.scratch === "core-lost";

const shellSnap = signal(makeFixtureShellSnapshot(true));
const scratchSnap = signal<ScratchSnapshot>(
  makeFixtureScratchSnapshot({
    open: isOpen,
    phase: isCoreLost ? "core_lost" : isOpen ? "ready" : "hidden",
    paneId: "p1",
    terminalId: "t1",
    root: "~/repos/sigo",
    name: "sigo",
    heading: "Scratch · sigo",
    zoomed: isZoomed,
    focusTarget: isOpen ? "scratch-input" : "main-pane",
    pasteMenuEnabled: isOpen,
    searchCommandEnabled: isOpen,
    recoveryAction: isCoreLost ? "reconnect" : "",
    foregroundBusy: boot.scratch === "running-dot",
    canOpen: boot.scratch !== "offline",
    disabledReason: boot.scratch === "offline" ? "offline" : "",
    hasLiveSession: isOpen,
  }),
);

function FixtureApp() {
  return (
    <Window id="fixture" title="ScratchTerminal Fixture" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <ScratchSheet
          scratch={scratchSnap}
          snapshot={shellSnap}
          theme={boot.theme}
          coreLost={() => isCoreLost}
        />
      </View>
    </Window>
  );
}

mount(FixtureApp);
