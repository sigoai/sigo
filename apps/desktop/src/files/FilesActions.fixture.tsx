import { mount, signal, View } from "nsh";
import type {
  FilePeekSliceVm,
  FilesRailSliceVm,
  LayoutShellSnapshot,
  ShellSnapshot,
} from "sigo-native";

import { DeskOverlayRoot, resolveRightRailSlot } from "../desktop-shell-slots.tsx";
import { DeskRightRailHost } from "../shell/DeskRightRailHost.tsx";
import {
  fixtureShellSignals,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../shell/fixture-snapshots.ts";
import { FILES_WIDTH } from "../shell/narrow-window.ts";
import { NO_RIGHT_PANEL } from "../shortcuts/index.ts";
import { Button, ToastViewport } from "../ui/index.ts";
import { makeFixtureFilePeekSlice, makeFixtureFilesRailSlice } from "./files-fixture-data.ts";

// The Files rail and File Peek mounted as the window mounts them, beside one focused terminal.
const shell = signal<ShellSnapshot>({
  ...makeFixtureShellSnapshot(true),
  connection: { ...makeFixtureShellSnapshot(true).connection, environmentId: "env-local" },
});
const layout = signal<LayoutShellSnapshot>({
  ...makeFixtureLayoutSnapshot("dark", false, true),
  coreId: "core-local",
});
const rail = signal<FilesRailSliceVm>(makeFixtureFilesRailSlice("ready"));
const peek = signal<FilePeekSliceVm>({ ...makeFixtureFilePeekSlice("file"), open: false });
const slot = resolveRightRailSlot({
  filesRail: rail,
  snapshot: fixtureShellSignals(shell),
  layout,
});

mount(() => (
  <View class="flex-1 flex-row bg-surface-ground">
    <DeskRightRailHost
      mode={() => "inline"}
      width={() => FILES_WIDTH}
      maxWidth={() => FILES_WIDTH}
      onResize={() => undefined}
      pageLeft={() => 0}
      onClose={() => {}}
      {...(slot && { slot })}
    >
      <View class="flex-1 items-start gap-1 p-2">
        <Button
          testID="open-peek"
          label="Open peek"
          onPress={() => peek.set({ ...peek(), open: true })}
        />
        <Button
          testID="show-other-computer"
          label="Other computer"
          onPress={() => layout.set({ ...layout(), coreId: "core-remote" })}
        />
        <Button
          testID="list-remote-files"
          label="Remote files"
          onPress={() => rail.set({ ...rail(), root: { ...rail().root, isLocal: false } })}
        />
        <Button
          testID="list-other-folder"
          label="Other folder"
          onPress={() =>
            rail.set({
              ...rail(),
              entries: rail().entries.map((row) =>
                Object.assign({}, row, { path: `other/${row.path}` }),
              ),
              changes: rail().changes.map((row) =>
                Object.assign({}, row, { path: `other/${row.path}` }),
              ),
            })
          }
        />
      </View>
    </DeskRightRailHost>
    <DeskOverlayRoot
      snapshot={fixtureShellSignals(shell)}
      layout={layout}
      filePeek={peek}
      sidebarCollapsed={() => false}
      rightRailInlineWidth={() => 0}
      rightPanel={() => NO_RIGHT_PANEL}
      coreLost={() => false}
      newTerminalOpen={() => false}
      onNewTerminalOpenChange={() => {}}
      resolvedTheme={() => "dark"}
      windowWidth={() => 1440}
      stageBounds={() => ({ x: 200, y: 0, width: 960, height: 900 })}
    />
    <ToastViewport />
  </View>
));
