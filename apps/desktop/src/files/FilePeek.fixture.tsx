import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { FilePeekSliceVm } from "sigo-native";

import { ToastViewport } from "../ui/index.ts";
import { FilePaneContent } from "./FilePaneContent.tsx";
import { FilePeekOverlay } from "./FilePeekOverlay.tsx";
import { isPaneState, makeFixtureFilePeekSlice } from "./files-fixture-data.ts";

/**
 * Screenshot & interactive fixture for `FilePeek` (`docs/design/FilePeek.dc.html`, SIGO-1112).
 */
export const FIXTURE_BOARD = "FilePeek";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { peek: "file" },
  { peek: "diff" },
  { peek: "markdown" },
  { peek: "selection" },
  { peek: "loading" },
  { peek: "gone" },
  { peek: "image" },
  { peek: "binary" },
  { peek: "oversized" },
  { peek: "fromTerminal" },
  { peek: "pane" },
  { peek: "error" },
  { peek: "paneError" },
  { peek: "offline" },
  { peek: "paneLoading" },
  { peek: "paneGone" },
  { peek: "paneBinary" },
  { peek: "paneImage" },
  { peek: "paneOffline" },
] as const;

async function readBootState(): Promise<{
  readonly peek: string;
  readonly theme: "dark" | "light";
}> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) return { peek: "file", theme };
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    const peek = typeof parsed["peek"] === "string" ? parsed["peek"] : "file";
    return { peek, theme };
  } catch {
    return { peek: "file", theme: "dark" };
  }
}

const boot = await readBootState();
const peekSlice = signal<FilePeekSliceVm>(makeFixtureFilePeekSlice(boot.peek));
const showsPane = isPaneState(boot.peek);
const initialSelection = boot.peek === "selection" ? { start: 8, end: 13 } : null;

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="FilePeek Fixture"
    defaultSize={FIXTURE_SIZE}
    titleBar={{ style: "hidden", height: 44 }}
  >
    <View class="relative flex-1 bg-surface-ground overflow-hidden">
      {showsPane ? (
        <View class="flex-1 m-3 rounded-(--radius-panel) overflow-hidden">
          <FilePaneContent
            paneId="pane-file-1"
            environmentId={() => peekSlice().environmentId}
            coreId={() => "core-local"}
            filePath={() => peekSlice().path}
            fixtureFile={peekSlice}
            onRetry={() => peekSlice.set(makeFixtureFilePeekSlice("pane"))}
          />
        </View>
      ) : (
        <FilePeekOverlay
          peek={peekSlice}
          windowWidth={() => FIXTURE_SIZE.width}
          targetTerminalName={() => "SIGO-13 wrap-up"}
          initialSelectedRange={initialSelection}
          onRetry={() => peekSlice.set(makeFixtureFilePeekSlice("file"))}
          onClose={() => peekSlice.set({ ...peekSlice(), open: false })}
          onSetViewMode={(mode) => peekSlice.set({ ...peekSlice(), viewMode: mode })}
          skipNativeMenuPopup
        />
      )}
      <ToastViewport />
    </View>
  </Window>
));
