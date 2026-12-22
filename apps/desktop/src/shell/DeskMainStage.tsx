import { type Accessor, computed, type JSX, View } from "nsh";

import type { DeskShellMainStageSlots, MainStageMode } from "./slots.ts";

export interface DeskMainStageProps {
  readonly mode: Accessor<MainStageMode>;
  readonly dimWorkbench?: Accessor<boolean>;
  readonly slots: DeskShellMainStageSlots;
  readonly recovery: () => JSX.Element;
  readonly webHeaderInset: Accessor<number>;
  readonly webPeekActive: Accessor<boolean>;
  readonly hiddenWorkbenchRailWidth: Accessor<number>;
}

/**
 * Persistent Main Stage host (`DeskShell.dc.html`, `DU-001`, SIGO-1104).
 *
 * Keeps Workbench (`SplitTree` / `sigo.pane`) and the Web surface host (`sigo.webview`)
 * permanently mounted and toggles visibility + pointer-events instead of unmounting. Switching
 * between Workbench, EmptyWork, CoreLost, and Web surface causes zero `sigo.pane` rebuilds and
 * zero whole-tree remounts.
 */
export function DeskMainStage(props: DeskMainStageProps) {
  const showWorkbench = computed(() => props.mode() === "workbench" || props.mode() === "coreLost");
  const workbenchHidden = computed(() => !showWorkbench());
  const showEmptyWork = computed(() => props.mode() === "emptyWork");
  const showWebSurface = computed(() => props.mode() === "webSurface");
  const showWebHost = computed(
    () => showWebSurface() || (props.webPeekActive() && props.mode() !== "recovery"),
  );
  const webInset = computed(() => (showWebSurface() ? props.webHeaderInset() : 0));
  const dimmed = computed(() => Boolean(props.dimWorkbench?.()) && showWorkbench());

  return (
    <View
      testID="desk-main-stage"
      class="relative flex-1 overflow-hidden p-1.5 pt-0 bg-surface-ground"
    >
      <View
        testID="desktop-workbench-stage-host"
        class="absolute inset-1.5 top-[44px] flex-col"
        style={{
          visibility: showWorkbench() ? "visible" : "hidden",
          pointerEvents: showWorkbench() && !dimmed() ? "auto" : "none",
          opacity: dimmed() ? 0.45 : 1,
          right: 6 + props.hiddenWorkbenchRailWidth(),
        }}
      >
        {props.slots.workbench ? props.slots.workbench({ hidden: workbenchHidden }) : null}
      </View>

      <View
        testID="desk-empty-work-stage-host"
        class="absolute inset-1.5 top-[44px] flex-col"
        style={{
          visibility: showEmptyWork() ? "visible" : "hidden",
          pointerEvents: showEmptyWork() ? "auto" : "none",
        }}
      >
        {props.slots.emptyWork ? props.slots.emptyWork() : null}
      </View>

      <View
        testID="desk-web-surface-stage-host"
        class={
          showWebSurface() ? "absolute inset-0 flex-col" : "absolute inset-1.5 top-[88px] flex-col"
        }
        style={{
          visibility: showWebHost() ? "visible" : "hidden",
          pointerEvents: showWebHost() ? "auto" : "none",
        }}
      >
        {props.slots.webSurface?.({ active: showWebHost, headerInset: webInset })}
      </View>

      <View
        testID="desk-core-lost-overlay-host"
        class="absolute top-[44px] left-1.5 right-1.5 z-10"
        style={{
          visibility: showWorkbench() || showEmptyWork() ? "visible" : "hidden",
          pointerEvents: "box-none",
        }}
      >
        {props.slots.coreLost ? props.slots.coreLost() : null}
      </View>

      {() =>
        props.mode() === "recovery" ? (
          <View class="absolute inset-0 top-[44px]">{props.recovery()}</View>
        ) : null
      }
    </View>
  );
}
