import { type Accessor, computed, effect, LayoutAnimation, reduceMotion, View } from "nsh";

import { Icon } from "../../ui/index.ts";
import {
  dropZoneAccessibilityLabel,
  type ResolvedDropZone,
  sameDropTarget,
} from "./pane-drag-model.ts";

export interface PaneDragHighlightOverlayProps {
  readonly dropZone: Accessor<ResolvedDropZone | null>;
  readonly reducedMotion?: Accessor<boolean>;
  readonly testID?: string;
  /** Optional mount observer fired when the underlying highlight view ref attaches. */
  readonly onMount?: () => void;
}

const MORPH_SPRING_ANIMATION = {
  duration: 200,
  update: {
    type: "spring" as const,
    springDamping: 0.85,
  },
};

const REDUCED_MOTION_FADE_ANIMATION = {
  duration: 120,
  update: {
    type: "easeOut" as const,
    property: "opacity" as const,
  },
};

/**
 * Single reusable stage-wide drop-zone highlight overlay (`PaneCard.dc.html` `drag=drop*`,
 * Decision 0082, `SIGO-1110`).
 *
 * Mounted once inside `SplitTree` and mutated in place via `LayoutAnimation` across all drop
 * zones (`dropLeft`, `dropRight`, `dropTop`, `dropBottom`, `dropSwap`, `dropOuter`) so switching
 * targets never unmounts or recreates the highlight view.
 */
export function PaneDragHighlightOverlay(props: PaneDragHighlightOverlayProps) {
  let prevTarget = props.dropZone()?.target ?? null;

  effect(() => {
    const next = props.dropZone();
    const nextTarget = next?.target ?? null;
    if (!sameDropTarget(prevTarget, nextTarget)) {
      const reduced = Boolean(props.reducedMotion?.()) || reduceMotion();
      if (prevTarget !== null && nextTarget !== null) {
        LayoutAnimation.configureNext(
          reduced ? REDUCED_MOTION_FADE_ANIMATION : MORPH_SPRING_ANIMATION,
        );
      }
      prevTarget = nextTarget;
    }
  });

  const active = computed(() => props.dropZone() !== null);
  const rect = computed(
    () => props.dropZone()?.highlightRect ?? { x: 0, y: 0, width: 0, height: 0 },
  );
  const isSwap = computed(() => Boolean(props.dropZone()?.isSwap));
  const isOuter = computed(() => Boolean(props.dropZone()?.isOuter));
  const label = computed(() => dropZoneAccessibilityLabel(props.dropZone()?.target ?? null));

  const overlayClass = computed(() =>
    isOuter()
      ? "items-center justify-center bg-accent-dim border-accent pointer-events-none"
      : "items-center justify-center bg-accent-dim border-accent rounded-(--radius-row) corner-squircle pointer-events-none",
  );

  return (
    <View
      ref={(el) => {
        if (el) props.onMount?.();
      }}
      testID={props.testID ?? "pane-drop-highlight-overlay"}
      role="region"
      accessibilityLabel={label()}
      class={overlayClass()}
      style={{
        position: "absolute",
        left: rect().x,
        top: rect().y,
        width: rect().width,
        height: rect().height,
        borderWidth: active() ? 1.5 : 0,
        opacity: active() ? 1 : 0,
        visibility: active() ? "visible" : "hidden",
        pointerEvents: "none",
      }}
    >
      <View
        testID="pane-drop-swap-icon"
        style={{
          opacity: isSwap() ? 1 : 0,
          visibility: isSwap() ? "visible" : "hidden",
        }}
      >
        <Icon name="arrow-left-right" tone="accent" class="w-7 h-7" />
      </View>
    </View>
  );
}

export interface PaneDragSourceDimProps {
  readonly paneId: string;
  readonly active: Accessor<boolean>;
}

/**
 * 55% `surface-ground` wash rendered over the dragged source pane card (`PaneCard.dc.html`
 * `drag=dragSource`, Decision 0082).
 */
export function PaneDragSourceDim(props: PaneDragSourceDimProps) {
  return (
    <View
      testID={`pane-drag-source-dim-${props.paneId}`}
      class="absolute inset-0 bg-surface-ground pointer-events-none"
      style={{
        opacity: props.active() ? 0.55 : 0,
        visibility: props.active() ? "visible" : "hidden",
        pointerEvents: "none",
      }}
    />
  );
}
