import { mount, signal, Text, View, type ViewRef } from "nsh";
import type { FilePeekSliceVm, FilesRailEntrySliceVm, FilesRailSliceVm } from "sigo-native";

import { Button, ToastViewport } from "../ui/index.ts";
import { FilePeekOverlay } from "./FilePeekOverlay.tsx";
import { makeFixtureFilePeekSlice, makeFixtureFilesRailSlice } from "./files-fixture-data.ts";
import type { FilesNavigation } from "./files-navigation.ts";
import { FilesRail } from "./FilesRail.tsx";
import { FilesViewButtons } from "./FilesViewButtons.tsx";

// The Files rail and File Peek over a small tree that opens, closes and filters in this file, beside
// a stand-in for the focused terminal.

function entry(path: string, isDirectory = false): FilesRailEntrySliceVm {
  const parts = path.split("/");
  return {
    path,
    name: parts.at(-1) ?? path,
    directory: isDirectory ? { expanded: false, loading: false, listed: true } : null,
    depth: parts.length - 1,
    gitStatus: null,
    containsChanges: false,
    ignored: false,
    liveAgent: null,
    matchStart: null,
    matchEnd: null,
  };
}

const ALL = [
  entry("docs", true),
  entry("docs/adr", true),
  entry("docs/adr/0001.md"),
  entry("docs/glossary.md"),
  entry("src", true),
  entry("src/app.ts"),
  entry("logo.bin"),
  entry("package.json"),
  entry("pane.ts"),
  ...Array.from({ length: 60 }, (_, index) => entry(`row-${String(index).padStart(2, "0")}.txt`)),
  entry("zebra.ts"),
] as const;

const expanded = new Set<string>();

function rows(): FilesRailEntrySliceVm[] {
  return ALL.filter((row) => {
    const parts = row.path.split("/");
    return parts.slice(1).every((_, index) => expanded.has(parts.slice(0, index + 1).join("/")));
  }).map((row) =>
    Object.assign({}, row, {
      directory: row.directory ? { ...row.directory, expanded: expanded.has(row.path) } : null,
    }),
  );
}

const ready = makeFixtureFilesRailSlice("ready");
const rail = signal<FilesRailSliceVm>({
  ...ready,
  entries: rows(),
  selectedPath: "docs",
  changes: [
    ...ready.changes,
    {
      path: "logo.bin",
      name: "logo.bin",
      dir: "",
      status: "M",
      untracked: false,
      added: 0,
      removed: 0,
      binary: true,
      liveAgent: null,
    },
  ],
});
const peek = signal<FilePeekSliceVm>({ ...makeFixtureFilePeekSlice("file"), open: false });
const terminalFocused = signal(false);
let terminal: ViewRef | undefined;

const navigation: FilesNavigation = {
  selectPath: (path) => rail.set({ ...rail(), selectedPath: path }),
  toggleDir: (path) => {
    if (!expanded.delete(path)) expanded.add(path);
    rail.set({ ...rail(), entries: rows() });
  },
  openFile: (path, mode) => {
    const binary = path.endsWith(".bin");
    const deleted = path.endsWith("legacy.tsx");
    rail.set({ ...rail(), selectedPath: path });
    const file = makeFixtureFilePeekSlice(binary ? "binary" : "file");
    peek.set({
      ...file,
      open: true,
      viewMode: mode,
      path,
      name: path.split("/").at(-1) ?? path,
      resolvedPath: `/Users/dev/sigo/${path}`,
      freshness: deleted ? "deleted" : "live",
      actions: { ...file.actions, canPinAsPane: !binary && !deleted },
    });
  },
  closePeek: () => peek.set({ ...peek(), open: false }),
  readChange: () => Promise.resolve(null),
};

mount(() => (
  <View class="flex-1 flex-row bg-surface-ground">
    <View class="flex-1 items-start gap-1 p-2">
      <View
        ref={(view: ViewRef) => {
          terminal = view;
        }}
        testID="terminal"
        focusable
        onFocus={() => terminalFocused.set(true)}
        onBlur={() => terminalFocused.set(false)}
      >
        <Text>{terminalFocused() ? "terminal has the keyboard" : "terminal waits"}</Text>
      </View>
      <Button
        testID="open-from-terminal"
        label="Open from terminal"
        onPress={() => {
          terminal?.focus();
          navigation.openFile("pane.ts", "file");
        }}
      />
      <FilesViewButtons
        view={() => (rail().activeTab === "changes" ? "changes" : "files")}
        changedFiles={() => rail().changesFileCount}
        words={() => true}
        onPress={(view) => rail.set({ ...rail(), activeTab: view })}
      />
      <Text testID="selected">{`selected ${rail().selectedPath ?? "nothing"}`}</Text>
      <Text testID="peeked">{peek().open ? `peek ${peek().path}` : "peek closed"}</Text>
      <Text testID="filter">
        {rail().filter.open ? `filter "${rail().filter.query}"` : "no filter"}
      </Text>
    </View>
    <View class="w-[360px]">
      <FilesRail
        slice={rail}
        peek={peek}
        navigation={navigation}
        onFocusTerminal={() => {}}
        insertTarget={() => "zsh"}
        onSetFilter={(open, query) =>
          rail.set({ ...rail(), filter: { ...rail().filter, open, query } })
        }
      />
    </View>
    <FilePeekOverlay
      peek={peek}
      rail={rail}
      navigation={navigation}
      insertTarget={() => "zsh"}
      onClose={navigation.closePeek}
      onFocusTerminal={() => terminal?.focus()}
    />
    <ToastViewport />
  </View>
));
