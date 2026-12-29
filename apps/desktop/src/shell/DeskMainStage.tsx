import { type Accessor, computed, type JSX, View } from "nsh";

import { CARD_CLASS } from "../ui/index.ts";
import { CARD_GAP, PANES_TOP } from "./narrow-window.ts";
import type { DeskShellMainStageSlots, MainStageMode } from "./slots.ts";

export interface DeskMainStageProps {
  readonly mode: Accessor<MainStageMode>;
  readonly dimWorkbench?: Accessor<boolean>;
  readonly slots: DeskShellMainStageSlots;
  readonly recovery: () => JSX.Element;
  /** The sidebar is open beside the stage, and its padding is the gap at the left of the cards. */
  readonly besideSidebar: Accessor<boolean>;
  /** A Space is in front, so its tabs are above the cards. */
  readonly tabs: Accessor<boolean>;
  /** Room for the sidebar button and window controls in the title row of a page. */
  readonly leadInset: Accessor<number>;
  /** The window is too narrow for a split. */
  readonly onePane: Accessor<boolean>;
  /** Out of focus behind an open file. */
  readonly blurred?: Accessor<boolean>;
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
 * Persistent Main Stage host (`DeskShell.dc.html`, `DU-001`, SIGO-1104, decisions 0168 and 0179).
 *
 * Every pane and every page is a card on the ground, 8px from the window edges. The panes of a
 * Space start below its tabs, and stay there while a page is in front, so no terminal changes its
 * size. Workbench (`SplitTree` / `sigo.pane`) and the Web surface host (`sigo.webview`) stay
 * mounted and only toggle visibility and pointer events, so switching causes zero `sigo.pane`
 * rebuilds.
 *
 * A full Web page has the whole stage and draws its own cards on it (decision 0203), so nothing
 * here cuts their edges. The stage reaches over the empty padding of the open sidebar, so that
 * page has the same gap on every side in every state of the sidebar.
 */
export function DeskMainStage(props: DeskMainStageProps) {
  const showWorkbench = computed(() => props.mode() === "workbench" || props.mode() === "coreLost");
  const workbenchHidden = computed(() => !showWorkbench());
  const showEmptyWork = computed(() => props.mode() === "emptyWork");
  const showWebSurface = computed(() => props.mode() === "webSurface");
  const showWebHost = computed(
    () => showWebSurface() || (props.webPeekActive() && props.mode() !== "recovery"),
  );
  // Only an open peek has the smaller frame. Behind the terminals a page keeps its size, so WebKit
  // lays nothing out again and a person finds it as they left it.
  const webPeek = computed(() => showWebHost() && !showWebSurface());
  const webInset = computed(() => {
    if (!showWebSurface()) return undefined;
    // A page counts from its own edge, which is a gap before its first card.
    const inset = props.leadInset();
    return inset > 0 ? CARD_GAP + inset : 0;
  });
  const dimmed = computed(() => Boolean(props.dimWorkbench?.()) && showWorkbench());
  const frame = { top: CARD_GAP, right: CARD_GAP, bottom: CARD_GAP, left: CARD_GAP };

  return (
    <View
      testID="desk-main-stage"
      class="relative flex-1 overflow-hidden bg-surface-ground"
      style={{
        filter: props.blurred?.() ? "blur(8px)" : "none",
        marginLeft: props.besideSidebar() ? -CARD_GAP : 0,
      }}
    >
      <View
        testID="desktop-workbench-stage-host"
        class="absolute flex-col"
        style={{
          ...frame,
          top: PANES_TOP,
          visibility: showWorkbench() ? "visible" : "hidden",
          pointerEvents: showWorkbench() && !dimmed() ? "auto" : "none",
          opacity: dimmed() ? 0.75 : 1,
          right: CARD_GAP + props.hiddenWorkbenchRailWidth(),
        }}
      >
        {props.slots.workbench
          ? props.slots.workbench({
              hidden: workbenchHidden,
              onePane: props.onePane,
            })
          : null}
      </View>

      <View
        testID="desk-empty-work-stage-host"
        class="absolute flex-col"
        style={{
          ...frame,
          ...(props.tabs() ? { top: PANES_TOP } : {}),
          ...shown(showEmptyWork()),
        }}
      >
        {props.slots.emptyWork?.({ active: showEmptyWork, onePane: props.onePane })}
      </View>

      <View
        testID="desk-web-surface-stage-host"
        class={`absolute flex-col ${webPeek() ? CARD_CLASS : ""}`}
        style={{
          ...(webPeek()
            ? { ...frame, top: CARD_GAP + PEEK_HEADER_HEIGHT }
            : { top: 0, right: 0, bottom: 0, left: 0 }),
          ...shown(showWebHost()),
        }}
      >
        {props.slots.webSurface?.({
          active: showWebHost,
          headerInset: webInset,
        })}
      </View>

      <View
        testID="desk-core-lost-overlay-host"
        class="absolute z-10"
        style={{
          ...frame,
          top: PANES_TOP,
          visibility: showWorkbench() || showEmptyWork() ? "visible" : "hidden",
          pointerEvents: "box-none",
        }}
      >
        {props.slots.coreLost ? props.slots.coreLost() : null}
      </View>

      {() =>
        props.mode() === "recovery" ? (
          <View class="absolute flex-col" style={frame}>
            {props.recovery()}
          </View>
        ) : null
      }
    </View>
  );
}
