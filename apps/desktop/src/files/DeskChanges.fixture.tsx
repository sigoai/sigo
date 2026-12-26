import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { FilePeekSliceVm, FilesChangeEntrySliceVm, FilesRailSliceVm } from "sigo-native";

import { Button, ToastViewport } from "../ui/index.ts";
import { watchChangesSheet } from "./changes-sheet.ts";
import { FilePeekOverlay } from "./FilePeekOverlay.tsx";
import { makeFixtureFilePeekSlice, makeFixtureFilesRailSlice } from "./files-fixture-data.ts";
import type { FilesNavigation } from "./files-navigation.ts";

/** The Changes sheet over a stand-in window (`docs/design/DeskChanges.dc.html`, Decision 0187). */
export const FIXTURE_BOARD = "DeskChanges";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { changes: "ready", width: "wide" },
  { changes: "ready", width: "narrow" },
  { changes: "live", width: "wide" },
  { changes: "deleted", width: "wide" },
  { changes: "noPreview", width: "wide" },
  { changes: "many", width: "wide" },
  { changes: "loading", width: "wide" },
  { changes: "failed", width: "wide" },
  { changes: "offline", width: "wide" },
  { changes: "clean", width: "wide" },
  { changes: "heavy", width: "wide" },
] as const;

function change(
  path: string,
  status: "A" | "M" | "D",
  added: number,
  removed: number,
): FilesChangeEntrySliceVm {
  const cut = path.lastIndexOf("/");
  return {
    path,
    name: path.slice(cut + 1),
    dir: cut < 0 ? "" : path.slice(0, cut),
    status,
    untracked: status === "A",
    added,
    removed,
    binary: path.endsWith(".bin"),
    liveAgent: null,
  };
}

const CHANGES = [
  change("src/panes/layout.ts", "M", 2, 1),
  change("src/panes/drop.ts", "A", 40, 0),
  change("src/legacy.ts", "D", 0, 3),
  change("logo.bin", "M", 0, 0),
  change("src/generated.ts", "M", 5_000, 12),
] as const;

const HEAVY_LINES = 450;
/** As many files and lines as a day of work leaves uncommitted. */
const HEAVY = Array.from({ length: 32 }, (_, index) =>
  change(`src/heavy/file-${index}.ts`, "A", HEAVY_LINES, 0),
);

const PATCHES: Record<string, string> = {
  ...Object.fromEntries(
    HEAVY.map(({ path }) => [
      path,
      `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${HEAVY_LINES} @@\n${Array.from(
        { length: HEAVY_LINES },
        (_, line) => `+export const value${line} = compute(${line}, "line ${line}");`,
      ).join("\n")}\n`,
    ]),
  ),
  "src/panes/layout.ts": `--- a/src/panes/layout.ts
+++ b/src/panes/layout.ts
@@ -41,5 +41,6 @@
 export function layout(panes: Pane[]) {
   const count = panes.length;
-  const width = 960 / count;
+  const width = Math.max(320, 1240 / count);
+  const height = 600;
   return panes.map((pane) => ({ pane, width }));
 }
`,
  "src/panes/drop.ts": `--- /dev/null
+++ b/src/panes/drop.ts
@@ -0,0 +1,40 @@
${Array.from({ length: 40 }, (_, index) => `+export const zone${index} = ${index};`).join("\n")}
`,
  "src/legacy.ts": `--- a/src/legacy.ts
+++ /dev/null
@@ -1,3 +0,0 @@
-export function legacy() {
-  return null;
-}
`,
  "src/generated.ts": `--- a/src/generated.ts
+++ b/src/generated.ts
@@ -1,1 +1,1 @@
-export const version = 1;
+export const version = 2;
`,
};

const raw = await Storage.getItem("sigo_fixture_state");
const boot = (raw ? JSON.parse(raw) : {}) as { changes?: string; width?: string };
const state = boot.changes ?? "ready";
const FIRST: Record<string, string> = {
  deleted: "src/legacy.ts",
  noPreview: "logo.bin",
  many: "src/generated.ts",
  heavy: "src/heavy/file-0.ts",
};
const LISTED = state === "heavy" ? HEAVY : CHANGES;

const rail = signal<FilesRailSliceVm>({
  ...makeFixtureFilesRailSlice("changed"),
  open: true,
  changes: LISTED.map((entry, index) =>
    Object.assign({}, entry, { liveAgent: state === "live" && index === 0 ? "claude" : null }),
  ),
  changesFileCount: LISTED.length,
  changesAdded: 5_042,
  changesRemoved: 16,
  offline: state === "offline",
});
const peek = signal<FilePeekSliceVm>({ ...makeFixtureFilePeekSlice("file"), open: false });
const answers = signal(state !== "failed");
const reads = signal<readonly string[]>([]);

const navigation: FilesNavigation = {
  selectPath: (path) => rail.set({ ...rail(), selectedPath: path }),
  toggleDir: () => {},
  openFile: (path, mode) => {
    const cut = path.lastIndexOf("/");
    rail.set({ ...rail(), selectedPath: path });
    const file = makeFixtureFilePeekSlice(path.endsWith(".bin") ? "binary" : "file");
    peek.set({
      ...file,
      open: true,
      source: "rail",
      rootHandle: rail().rootHandle,
      viewMode: mode,
      path,
      name: path.slice(cut + 1),
      dir: cut < 0 ? "" : path.slice(0, cut),
      resolvedPath: `/Users/dev/sigo/${path}`,
      diffPatch: "",
      actions: {
        ...file.actions,
        canPinAsPane: !path.endsWith(".bin") && path !== "src/legacy.ts",
      },
    });
  },
  closePeek: () => peek.set({ ...peek(), open: false }),
  readChange: (path) => {
    reads.set([...reads(), path]);
    if (state === "loading") return new Promise(() => {});
    return Promise.resolve(answers() ? (PATCHES[path] ?? "") : null);
  },
};
const commitAll = () =>
  rail.set({ ...rail(), changes: [], changesFileCount: 0, changesAdded: 0, changesRemoved: 0 });

const changesSheet = watchChangesSheet(rail, peek);
navigation.openFile(FIRST[state] ?? "src/panes/layout.ts", "diff");
if (state === "clean") commitAll();

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="DeskChanges Fixture"
    defaultSize={FIXTURE_SIZE}
    titleBar={{ style: "hidden", height: 44 }}
  >
    <View class="relative flex-1 bg-surface-ground overflow-hidden">
      <View class="absolute left-0 bottom-0 z-40 flex-row items-center gap-2 px-2">
        <Text testID="open-file">{peek().open ? `open ${peek().path}` : "closed"}</Text>
        <Text testID="read-files">{`read ${reads().length}`}</Text>
        <Button testID="commit-all" label="Commit all" onPress={commitAll} />
        <Button testID="answer" label="Answer again" onPress={() => answers.set(true)} />
        <Button
          testID="open-from-files"
          label="Open from Files"
          onPress={() => {
            navigation.closePeek();
            rail.set({ ...rail(), activeTab: "files" });
            navigation.openFile("src/panes/drop.ts", "file");
          }}
        />
      </View>
      <FilePeekOverlay
        peek={peek}
        rail={rail}
        changesSheet={changesSheet}
        navigation={navigation}
        windowWidth={() => (boot.width === "narrow" ? 1000 : FIXTURE_SIZE.width)}
        insertTarget={() => "claude"}
        onClose={navigation.closePeek}
        onSetViewMode={(mode) => peek.set({ ...peek(), viewMode: mode })}
        skipNativeMenuPopup
      />
      <ToastViewport />
    </View>
  </Window>
));
