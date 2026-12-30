import { mount, setColorScheme, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ScratchSnapshot, ShellSnapshot } from "sigo-native";

import {
  fixtureShellSignals,
  makeFixtureScratchSnapshot,
  makeFixtureShellSnapshot,
} from "../../shell/fixture-snapshots.ts";
import { Button } from "../../ui/index.ts";
import { ScratchSheet, type ScratchSheetActionOverrides } from "./ScratchSheet.tsx";

const shellSnap = signal<ShellSnapshot>({
  ...makeFixtureShellSnapshot(true),
});
const scratchSnap = signal<ScratchSnapshot>(
  makeFixtureScratchSnapshot({
    open: false,
    phase: "hidden",
    paneId: "p1",
    terminalId: "t1",
    root: "/Users/dev/repos/sigo",
    name: "sigo",
    heading: "Scratch · sigo",
    focusTarget: "main-pane",
    disabledReason: "",
  }),
);
const stageWidth = signal(1164);
const stageHeight = signal(850);
const actionLog = signal("idle");
const geometryLog = signal("");
const sheetSizeLog = signal("");
const focusLog = signal("main-pane");

const actions: ScratchSheetActionOverrides = {
  setStageGeometry: (width, height) => {
    stageWidth.set(Math.round(width));
    stageHeight.set(Math.round(height));
    geometryLog.set(`${Math.round(width)}x${Math.round(height)}`);
  },
  setSheetSize: (width, height) => {
    sheetSizeLog.set(`${Math.round(width)}x${Math.round(height)}`);
  },
  setSheetHeight: (heightPx) => {
    actionLog.set(`height:${Math.round(heightPx)}`);
    scratchSnap.set({
      ...scratchSnap(),
      heightPx: Math.round(heightPx),
      heightRatio: Math.round(heightPx) / stageHeight(),
    });
  },
  toggleZoom: () => {
    const zoomed = !scratchSnap().zoomed;
    actionLog.set(`zoom:${zoomed}`);
    scratchSnap.set({ ...scratchSnap(), zoomed });
  },
  close: () => {
    actionLog.set("close");
    scratchSnap.set({
      ...scratchSnap(),
      open: false,
      phase: "hidden",
      focusTarget: "main-pane",
    });
  },
  setFocus: (target) => {
    focusLog.set(target);
    scratchSnap.set({ ...scratchSnap(), focusTarget: target });
  },
  retry: () => actionLog.set("retry"),
  dismissError: () => {
    actionLog.set("dismissError");
    scratchSnap.set({ ...scratchSnap(), error: "", recoveryAction: "" });
  },
};

function InteractionHarness() {
  return (
    <Window
      id="fixture"
      title="ScratchSheet Interaction"
      defaultSize={{ width: 1440, height: 900 }}
    >
      <View testID="fixture-root" class="relative flex-1 bg-surface-ground">
        <View class="absolute left-3 top-10 flex-col gap-1">
          <Text testID="fixture-stage">
            {() => `stage:${stageWidth()}x${stageHeight()} pty:120x36`}
          </Text>
          <Text testID="fixture-action">{actionLog}</Text>
          <Text testID="fixture-geometry">{geometryLog}</Text>
          <Text testID="fixture-sheet-size">{sheetSizeLog}</Text>
          <Text testID="fixture-focus">{focusLog}</Text>
          <View class="flex-row gap-1">
            <Button
              testID="btn-open"
              size="sm"
              label="Open"
              onPress={() =>
                scratchSnap.set({
                  ...scratchSnap(),
                  open: true,
                  phase: "ready",
                  focusTarget: "scratch-input",
                })
              }
            />
            <Button
              testID="btn-ready-opening"
              size="sm"
              label="Opening"
              onPress={() =>
                scratchSnap.set({
                  ...scratchSnap(),
                  open: true,
                  phase: "opening",
                  focusTarget: "scratch-input",
                })
              }
            />
            <Button
              testID="btn-become-ready"
              size="sm"
              label="Ready"
              onPress={() =>
                scratchSnap.set({
                  ...scratchSnap(),
                  open: true,
                  phase: "ready",
                  focusTarget: "scratch-input",
                })
              }
            />
            <Button
              testID="btn-core-lost"
              size="sm"
              label="Core lost"
              onPress={() =>
                scratchSnap.set({
                  ...scratchSnap(),
                  open: true,
                  phase: "core_lost",
                  error: "The computer disconnected.",
                  recoveryAction: "reconnect",
                })
              }
            />
            <Button
              testID="btn-error"
              size="sm"
              label="Error"
              onPress={() =>
                scratchSnap.set({
                  ...scratchSnap(),
                  open: true,
                  phase: "error",
                  error: "Could not start the Scratch terminal.",
                  recoveryAction: "retry",
                })
              }
            />
            <Button
              testID="btn-ready-error"
              size="sm"
              label="Placement error"
              onPress={() =>
                scratchSnap.set({
                  ...scratchSnap(),
                  open: true,
                  phase: "ready",
                  error: "Could not place Scratch beside the pane.",
                  recoveryAction: "retry_open_as_pane",
                })
              }
            />
            <Button
              testID="btn-toggle-reduced"
              size="sm"
              label="Reduced"
              onPress={() =>
                shellSnap.set({
                  ...shellSnap(),
                  window: {
                    ...shellSnap().window,
                    reducedMotion: !shellSnap().window.reducedMotion,
                  },
                })
              }
            />
          </View>
        </View>
        <View
          class="absolute left-[800px] top-[534px] size-1"
          onMouseMove={() => actionLog.set("stage-hovered")}
        >
          <View testID="fixture-stage-probe" class="size-1" style={{ pointerEvents: "none" }} />
        </View>
        <ScratchSheet
          scratch={scratchSnap}
          snapshot={fixtureShellSignals(shellSnap)}
          theme="dark"
          stageBounds={() => ({
            x: 270,
            y: 44,
            width: stageWidth(),
            height: stageHeight(),
          })}
          reducedMotion={() => shellSnap().window.reducedMotion}
          actions={actions}
          onOpenAsPane={() => actionLog.set("openAsPane")}
        />
      </View>
    </Window>
  );
}

setColorScheme("dark");
mount(InteractionHarness);
