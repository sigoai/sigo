import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { FilesRailSliceVm } from "sigo-native";

import { CARD_GAP, RIGHT_RAIL_WIDTH } from "../shell/index.ts";
import { CARD_CLASS } from "../ui/index.ts";
import { makeFixtureFilesRailSlice } from "./files-fixture-data.ts";
import { nativeFilesNavigation } from "./files-navigation.ts";
import { FilesRail } from "./FilesRail.tsx";
import { FilesViewButtons } from "./FilesViewButtons.tsx";

/**
 * Screenshot & interactive fixture for `DeskFiles` (`docs/design/DeskFiles.dc.html`, SIGO-1112).
 */
export const FIXTURE_BOARD = "DeskFiles";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { files: "ready", titlebar: "mac" },
  { files: "loading", titlebar: "mac" },
  { files: "changed", titlebar: "mac" },
  { files: "long", titlebar: "mac" },
  { files: "clean", titlebar: "mac", width: "wide" },
  { files: "nogit", titlebar: "mac", width: "wide" },
  { files: "filter", titlebar: "mac" },
  { files: "truncated", titlebar: "mac" },
  { files: "offline", titlebar: "mac" },
  { files: "refused", titlebar: "mac", width: "wide" },
  { files: "drag", titlebar: "mac" },
  { files: "menu", titlebar: "mac" },
  { files: "error", titlebar: "mac" },
] as const;

async function readBootState(): Promise<{
  readonly files: string;
  readonly theme: "dark" | "light";
}> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) return { files: "ready", theme };
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    const files = typeof parsed["files"] === "string" ? parsed["files"] : "ready";
    return { files, theme };
  } catch {
    return { files: "ready", theme: "dark" };
  }
}

const boot = await readBootState();
const railSlice = signal<FilesRailSliceVm>(makeFixtureFilesRailSlice(boot.files));

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="DeskFiles Fixture"
    defaultSize={FIXTURE_SIZE}
    titleBar={{ style: "hidden", height: 60 }}
  >
    <View class="flex-1 flex-row bg-surface-ground overflow-hidden">
      <View class="flex-1 items-end">
        <View class="h-[44px] justify-center">
          <FilesViewButtons
            view={() => (railSlice().activeTab === "changes" ? "changes" : "files")}
            changedFiles={() => railSlice().changesFileCount}
            words={() => true}
            onPress={(view) => railSlice.set({ ...railSlice(), activeTab: view })}
          />
        </View>
        <View class="flex-1 self-stretch bg-surface-pane m-2 mt-0 rounded-(--radius-panel)" />
      </View>
      <View
        class={`m-2 ml-0 shrink-0 bg-surface-pane ${CARD_CLASS}`}
        style={{ width: RIGHT_RAIL_WIDTH - CARD_GAP }}
      >
        <FilesRail
          slice={railSlice}
          initialRefusedFile={boot.files === "refused" ? "collect.rs" : undefined}
          onFocusTerminal={() => {}}
          insertTarget={() => "SIGO-13 wrap-up"}
          onRetry={() => railSlice.set(makeFixtureFilesRailSlice("ready"))}
          navigation={{
            ...nativeFilesNavigation,
            selectPath: (path) => railSlice.set({ ...railSlice(), selectedPath: path }),
          }}
          onTogglePin={() =>
            railSlice.set({
              ...railSlice(),
              root: { ...railSlice().root, pinned: !railSlice().root.pinned },
            })
          }
          onSetFilter={(open, query) =>
            railSlice.set({ ...railSlice(), filter: { ...railSlice().filter, open, query } })
          }
          skipNativeMenuPopup
        />
      </View>
    </View>
  </Window>
));
