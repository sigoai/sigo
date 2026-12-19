import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { FilePeekSliceVm } from "sigo-native";

import { FilePeekOverlay } from "./FilePeekOverlay.tsx";
import { makeFixtureFilePeekSlice } from "./files-fixture-data.ts";

/**
 * Screenshot & interactive fixture for `FilePeekWide` (`docs/design/FilePeekWide.dc.html`, SIGO-1112).
 */
export const FIXTURE_BOARD = "FilePeekWide";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1920, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{ peek: "diff" }, { peek: "selection" }] as const;

async function readBootState(): Promise<{
  readonly peek: string;
  readonly theme: "dark" | "light";
}> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) return { peek: "diff", theme };
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    const peek = typeof parsed["peek"] === "string" ? parsed["peek"] : "diff";
    return { peek, theme };
  } catch {
    return { peek: "diff", theme: "dark" };
  }
}

const boot = await readBootState();
const peekSlice = signal<FilePeekSliceVm>(makeFixtureFilePeekSlice(boot.peek));
const initialSelection = boot.peek === "selection" ? { start: 8, end: 13 } : null;

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="FilePeekWide Fixture"
    defaultSize={FIXTURE_SIZE}
    titleBar={{ style: "hidden", height: 44 }}
  >
    <View class="relative flex-1 bg-surface-ground overflow-hidden">
      <FilePeekOverlay
        peek={peekSlice}
        windowWidth={() => FIXTURE_SIZE.width}
        wide
        targetTerminalName={() => "SIGO-13 wrap-up"}
        initialSelectedRange={initialSelection}
        onClose={() => peekSlice.set({ ...peekSlice(), open: false })}
        onSetViewMode={(mode) => peekSlice.set({ ...peekSlice(), viewMode: mode })}
        skipNativeMenuPopup
      />
    </View>
  </Window>
));
