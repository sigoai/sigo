import { type Accessor, createAnimatedValue, signal } from "nsh";
import { type ScratchSnapshot, SigoScratch } from "sigo-native";

import type { ShellSignals } from "../../shell/shell-signals.ts";
import type { PaneSurfaceHandle } from "../../terminal/index.ts";
import {
  createScratchSheetActions,
  type ScratchSheetActionOverrides,
  invokeScratchCommand,
} from "./scratch-sheet-actions.ts";
import type { ScratchStageBounds } from "./scratch-sheet-model.ts";
import { installScratchSheetMotion } from "./scratch-sheet-motion.ts";
import { createScratchSheetResize } from "./scratch-sheet-resize.ts";
import {
  createScratchSheetDisplayState,
  createScratchSheetGridState,
  type ScratchSheetGridState,
  createScratchSheetStyleState,
} from "./scratch-sheet-state.ts";
import {
  installScratchSheetFocusSync,
  installScratchSheetGeometrySync,
} from "./scratch-sheet-sync.ts";

export type { ScratchSheetActionOverrides } from "./scratch-sheet-actions.ts";

export interface ScratchSheetProps {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: ShellSignals;
  readonly theme?: string;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly coreLost?: Accessor<boolean>;
  readonly stageBounds?: Accessor<ScratchStageBounds | undefined>;
  readonly reducedMotion?: Accessor<boolean>;
  readonly onOpenAsPane?: () => void | Promise<void>;
  /** Optional command overrides; when omitted, actions dispatch to the native `SigoScratch` module. */
  readonly actions?: ScratchSheetActionOverrides;
}

function createScratchSheetStyles(
  props: ScratchSheetProps,
  input: {
    readonly present: Accessor<boolean>;
    readonly exiting: Accessor<boolean>;
    readonly view: ReturnType<typeof createScratchSheetDisplayState>;
    readonly gridState: ScratchSheetGridState;
    readonly resize: ReturnType<typeof createScratchSheetResize>;
    readonly handleHovered: Accessor<boolean>;
    readonly handleFocused: Accessor<boolean>;
    readonly slideY: ReturnType<typeof createAnimatedValue>;
    readonly viewport: Accessor<{ readonly width: number; readonly height: number }>;
    readonly zoomTail: Accessor<number | null>;
  },
) {
  return createScratchSheetStyleState({
    ...(props.theme !== undefined ? { theme: props.theme } : {}),
    present: input.present,
    exiting: input.exiting,
    display: input.view.display,
    dimmed: input.view.dimmed,
    canOpenAsPane: input.view.canOpenAsPane,
    sheetRect: input.gridState.sheetRect,
    resizing: input.resize.resizing,
    handleHovered: input.handleHovered,
    handleFocused: input.handleFocused,
    slideY: input.slideY,
    viewport: input.viewport,
    zoomTail: input.zoomTail,
  });
}

function createScratchSheetSignals(props: ScratchSheetProps) {
  return {
    viewport: signal({ width: 0, height: 0 }),
    present: signal(props.scratch().open),
    exiting: signal(false),
    retained: signal(props.scratch()),
    localBusy: signal(false),
    surfaceRef: signal<PaneSurfaceHandle | undefined>(undefined),
    handleHovered: signal(false),
    handleFocused: signal(false),
    slideY: createAnimatedValue(0),
    zoomTail: signal<number | null>(null),
  };
}

function createScratchSheetShellModel(props: ScratchSheetProps) {
  const signals = createScratchSheetSignals(props);
  const view = createScratchSheetDisplayState({
    scratch: props.scratch,
    snapshot: props.snapshot,
    ...(props.coreLost ? { coreLost: props.coreLost } : {}),
    exiting: signals.exiting,
    localBusy: signals.localBusy,
    retained: signals.retained,
  });
  let gridState!: ScratchSheetGridState;
  const resize = createScratchSheetResize({
    grid: () => gridState.grid(),
    display: view.display,
    scratch: props.scratch,
    exiting: signals.exiting,
    onCommit: (clamped) => commitSheetHeight(props, clamped),
  });
  gridState = createScratchSheetGridState({
    ...(props.stageBounds ? { stageBounds: props.stageBounds } : {}),
    ...(props.sidebarCollapsed ? { sidebarCollapsed: props.sidebarCollapsed } : {}),
    viewport: signals.viewport,
    display: view.display,
    dragHeight: resize.dragHeight,
    pendingHeight: resize.pendingHeight,
  });
  const styles = createScratchSheetStyles(props, {
    present: signals.present,
    exiting: signals.exiting,
    view,
    gridState,
    resize,
    handleHovered: signals.handleHovered,
    handleFocused: signals.handleFocused,
    slideY: signals.slideY,
    viewport: signals.viewport,
    zoomTail: signals.zoomTail,
  });
  return { ...signals, view, gridState, resize, styles };
}

function commitSheetHeight(props: ScratchSheetProps, clamped: number): void {
  if (props.actions?.setSheetHeight) {
    props.actions.setSheetHeight(clamped);
    return;
  }
  invokeScratchCommand(
    () => SigoScratch.setSheetHeight(clamped),
    "Could not resize Scratch. Try again.",
  );
}

function createScratchSheetGeometryHandlers(props: ScratchSheetProps) {
  return {
    setStageGeometry: (width: number, height: number) => {
      if (props.actions?.setStageGeometry) {
        props.actions.setStageGeometry(width, height);
        return;
      }
      invokeScratchCommand(
        () => SigoScratch.setStageGeometry(width, height),
        "Could not size Scratch. Try again.",
      );
    },
    setSheetSize: (width: number, height: number) => {
      if (props.actions?.setSheetSize) {
        props.actions.setSheetSize(width, height);
        return;
      }
      invokeScratchCommand(
        () => SigoScratch.setSheetSize(width, height),
        "Could not size Scratch. Try again.",
      );
    },
  };
}

/** Reactive model, drag/keyboard resize, shortcuts, and reversible slide controller for ScratchSheet. */
export function createScratchSheetController(props: ScratchSheetProps) {
  const shell = createScratchSheetShellModel(props);
  const actions = createScratchSheetActions({
    ...(props.actions ? { overrides: props.actions } : {}),
    ...(props.onOpenAsPane ? { onOpenAsPane: props.onOpenAsPane } : {}),
    localBusy: shell.localBusy,
    display: shell.view.display,
    exiting: shell.exiting,
    canOpenAsPane: shell.view.canOpenAsPane,
    surfaceRef: shell.surfaceRef,
  });
  installScratchSheetMotion({
    scratch: props.scratch,
    snapshot: props.snapshot,
    ...(props.reducedMotion ? { reducedMotion: props.reducedMotion } : {}),
    present: shell.present,
    exiting: shell.exiting,
    retained: shell.retained,
    slideY: shell.slideY,
    zoomTail: shell.zoomTail,
    hiddenOffset: shell.gridState.hiddenOffset,
    zoomTravel: shell.gridState.zoomTravel,
  });
  const geometry = createScratchSheetGeometryHandlers(props);
  installScratchSheetGeometrySync({
    grid: shell.gridState.grid,
    sheetRect: shell.gridState.sheetRect,
    present: shell.present,
    setStageGeometry: geometry.setStageGeometry,
    setSheetSize: geometry.setSheetSize,
  });
  installScratchSheetFocusSync({
    scratch: props.scratch,
    exiting: shell.exiting,
    focusTerminalSurface: actions.focusTerminalSurface,
    openAsPane: actions.handleOpenAsPane,
  });
  return {
    viewport: shell.viewport,
    present: shell.present,
    exiting: shell.exiting,
    surfaceRef: shell.surfaceRef,
    handleHovered: shell.handleHovered,
    handleFocused: shell.handleFocused,
    ...shell.view,
    ...shell.gridState,
    ...shell.styles,
    ...shell.resize,
    ...actions,
  };
}

export type ScratchSheetController = ReturnType<typeof createScratchSheetController>;
