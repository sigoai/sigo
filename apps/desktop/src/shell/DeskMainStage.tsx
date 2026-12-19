import { type Accessor, computed, View } from "nsh";

import type { DeskShellMainStageSlots, MainStageMode } from "./slots.ts";

export interface DeskMainStageProps {
  readonly mode: Accessor<MainStageMode>;
  readonly dimWorkbench?: Accessor<boolean>;
  readonly slots: DeskShellMainStageSlots;
}

/**
 * Persistent Main Stage host (`DeskShell.dc.html`, `DU-001`, SIGO-1104).
 *
 * Keeps Workbench (`SplitTree` / `sigo.pane`) and the pre-warmed Web surface (`sigo.webview`)
 * permanently mounted and toggles visibility + pointer-events instead of unmounting. Switching
 * between Workbench, EmptyWork, CoreLost, and Web surface causes zero `sigo.pane` rebuilds and
 * zero whole-tree remounts.
 */
export function DeskMainStage(props: DeskMainStageProps) {
  const showWorkbench = computed(() => props.mode() === "workbench" || props.mode() === "coreLost");
  const workbenchHidden = computed(() => !showWorkbench());
  const showEmptyWork = computed(() => props.mode() === "emptyWork");
  const showWebSurface = computed(() => props.mode() === "webSurface");
  const dimmed = computed(() => Boolean(props.dimWorkbench?.()) && showWorkbench());

  return (
    <View
      testID="desk-main-stage"
      class="relative flex-1 overflow-hidden p-1.5 pt-0 bg-surface-ground"
    >
      <View
        testID="desktop-workbench-stage-host"
        class="absolute inset-1.5 top-0 flex-col"
        style={{
          visibility: showWorkbench() ? "visible" : "hidden",
          pointerEvents: showWorkbench() && !dimmed() ? "auto" : "none",
          opacity: dimmed() ? 0.45 : 1,
        }}
      >
        {props.slots.workbench ? props.slots.workbench({ hidden: workbenchHidden }) : null}
      </View>

      <View
        testID="desk-empty-work-stage-host"
        class="absolute inset-1.5 top-0 flex-col"
        style={{
          visibility: showEmptyWork() ? "visible" : "hidden",
          pointerEvents: showEmptyWork() ? "auto" : "none",
        }}
      >
        {props.slots.emptyWork ? props.slots.emptyWork() : null}
      </View>

      <View
        testID="desk-web-surface-stage-host"
        class="absolute inset-1.5 top-0 flex-col"
        style={{
          visibility: showWebSurface() ? "visible" : "hidden",
          pointerEvents: showWebSurface() ? "auto" : "none",
        }}
      >
        {props.slots.webSurface ? props.slots.webSurface({ active: showWebSurface }) : null}
      </View>

      <View
        testID="desk-core-lost-overlay-host"
        class="absolute top-0 left-1.5 right-1.5 z-10"
        style={{
          pointerEvents: "box-none",
        }}
      >
        {props.slots.coreLost ? props.slots.coreLost() : null}
      </View>
    </View>
  );
}
