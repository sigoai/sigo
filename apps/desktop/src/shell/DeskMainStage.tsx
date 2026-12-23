import { type Accessor, computed, type JSX, View } from "nsh";

import { CARD_CLASS } from "../ui/index.ts";
import { CARD_GAP } from "./narrow-window.ts";
import type { DeskShellMainStageSlots, MainStageMode } from "./slots.ts";

export interface DeskMainStageProps {
  readonly mode: Accessor<MainStageMode>;
  readonly dimWorkbench?: Accessor<boolean>;
  readonly slots: DeskShellMainStageSlots;
  readonly recovery: () => JSX.Element;
  /** Gap at the left: none beside the open sidebar, which has its own padding. */
  readonly leftInset: Accessor<number>;
  /** Room for the sidebar button and window controls in the first title row. */
  readonly leadInset: Accessor<number>;
  readonly webPeekActive: Accessor<boolean>;
  readonly hiddenWorkbenchRailWidth: Accessor<number>;
}

/** Height of an Explainer peek's own header, drawn natively above its Web page. */
const PEEK_HEADER_HEIGHT = 40;

function shown(visible: boolean) {
  return {
    visibility: visible ? ("visible" as const) : ("hidden" as const),
    pointerEvents: visible ? ("auto" as const) : ("none" as const),
  };
}

/**
 * Persistent Main Stage host (`DeskShell.dc.html`, `DU-001`, SIGO-1104, decision 0168).
 *
 * There is no top bar: every pane and every page is a card on the ground, 8px from the window
 * edges. Workbench (`SplitTree` / `sigo.pane`) and the Web surface host (`sigo.webview`) stay
 * mounted and only toggle visibility and pointer events, so switching causes zero `sigo.pane`
 * rebuilds.
 */
export function DeskMainStage(props: DeskMainStageProps) {
  const showWorkbench = computed(() => props.mode() === "workbench" || props.mode() === "coreLost");
  const workbenchHidden = computed(() => !showWorkbench());
  const showEmptyWork = computed(() => props.mode() === "emptyWork");
  const showWebSurface = computed(() => props.mode() === "webSurface");
  const showWebHost = computed(
    () => showWebSurface() || (props.webPeekActive() && props.mode() !== "recovery"),
  );
  const webInset = computed(() => (showWebSurface() ? props.leadInset() : 0));
  const dimmed = computed(() => Boolean(props.dimWorkbench?.()) && showWorkbench());
  const frame = () => ({
    top: CARD_GAP,
    right: CARD_GAP,
    bottom: CARD_GAP,
    left: props.leftInset(),
  });

  return (
    <View testID="desk-main-stage" class="relative flex-1 overflow-hidden bg-surface-ground">
      <View
        testID="desktop-workbench-stage-host"
        class="absolute flex-col"
        style={{
          ...frame(),
          visibility: showWorkbench() ? "visible" : "hidden",
          pointerEvents: showWorkbench() && !dimmed() ? "auto" : "none",
          opacity: dimmed() ? 0.75 : 1,
          right: CARD_GAP + props.hiddenWorkbenchRailWidth(),
        }}
      >
        {props.slots.workbench
          ? props.slots.workbench({ hidden: workbenchHidden, leadInset: props.leadInset })
          : null}
      </View>

      <View
        testID="desk-empty-work-stage-host"
        class={`absolute flex-col ${CARD_CLASS}`}
        style={{ ...frame(), ...shown(showEmptyWork()) }}
      >
        {props.slots.emptyWork ? props.slots.emptyWork() : null}
      </View>

      {() =>
        props.mode() === "home" && props.slots.home ? (
          <View
            testID="desk-home-stage-host"
            class={`absolute flex-col bg-surface-pane ${CARD_CLASS}`}
            style={frame()}
          >
            {props.slots.home()}
          </View>
        ) : null
      }

      <View
        testID="desk-web-surface-stage-host"
        class={`absolute flex-col ${CARD_CLASS}`}
        style={{
          ...frame(),
          ...(showWebSurface() ? {} : { top: CARD_GAP + PEEK_HEADER_HEIGHT }),
          ...shown(showWebHost()),
        }}
      >
        {props.slots.webSurface?.({ active: showWebHost, headerInset: webInset })}
      </View>

      <View
        testID="desk-core-lost-overlay-host"
        class="absolute bottom-[24px] left-0 right-0 z-10 items-center"
        style={{
          visibility: showWorkbench() || showEmptyWork() ? "visible" : "hidden",
          pointerEvents: "box-none",
        }}
      >
        {props.slots.coreLost ? props.slots.coreLost() : null}
      </View>

      {() =>
        props.mode() === "recovery" ? (
          <View class={`absolute bg-surface-pane ${CARD_CLASS}`} style={frame()}>
            {props.recovery()}
          </View>
        ) : null
      }
    </View>
  );
}
