import type { Accessor, Signal } from "nsh";
import { type ScratchSnapshot, SigoScratch } from "sigo-native";

import type { PaneSurfaceHandle } from "../../terminal/index.ts";
import { toast } from "../../ui/index.ts";

export interface ScratchSheetActionOverrides {
  readonly close?: () => void;
  readonly setFocus?: (target: string) => void;
  readonly setSheetHeight?: (heightPx: number) => void;
  readonly setSheetSize?: (width: number, height: number) => void;
  readonly setStageGeometry?: (width: number, height: number) => void;
  readonly toggleZoom?: () => void;
  readonly retry?: () => void;
  readonly dismissError?: () => void;
}

export interface ScratchSheetActionDeps {
  readonly overrides?: ScratchSheetActionOverrides;
  readonly onOpenAsPane?: () => void | Promise<void>;
  readonly localBusy: Signal<boolean>;
  readonly display: Accessor<ScratchSnapshot>;
  readonly exiting: Accessor<boolean>;
  readonly canOpenAsPane: Accessor<boolean>;
  readonly surfaceRef: Signal<PaneSurfaceHandle | undefined>;
}

function actionErrorCopy(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  return fallback;
}

function reportActionFailure(error: unknown, fallback: string): void {
  toast({ title: actionErrorCopy(error, fallback), tone: "danger" });
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === "object" && value !== null && typeof (value as Promise<T>).then === "function"
  );
}

/** Dispatches a Scratch command and surfaces unexpected failures as an actionable toast. */
export function invokeScratchCommand<T>(
  command: () => T | Promise<T>,
  failureMessage: string,
): void {
  try {
    const result = command();
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch((error: unknown) => {
        reportActionFailure(error, failureMessage);
      });
    }
  } catch (error: unknown) {
    reportActionFailure(error, failureMessage);
  }
}

export function reportScratchActionFailure(error: unknown, fallback: string): void {
  reportActionFailure(error, fallback);
}

/** Builds the sheet's focus, close, zoom, error, and `Open as pane` command handlers. */
export function createScratchSheetActions(deps: ScratchSheetActionDeps) {
  const setFocusTarget = (target: string) => {
    if (deps.overrides?.setFocus) {
      deps.overrides.setFocus(target);
      return;
    }
    invokeScratchCommand(
      () => SigoScratch.setFocus(target),
      "Could not focus the Scratch surface. Try again.",
    );
  };
  const focusTerminalSurface = () => deps.surfaceRef()?.command("focus", {});
  const focusScratchInput = () => {
    if (deps.exiting() || deps.display().phase !== "ready") return;
    setFocusTarget("scratch-input");
    focusTerminalSurface();
  };
  const handleOpenAsPane = () => {
    if (!deps.canOpenAsPane()) return;
    if (deps.onOpenAsPane) {
      void Promise.resolve(deps.onOpenAsPane()).catch((error: unknown) => {
        reportActionFailure(
          error,
          "Could not open Scratch as a pane. Check the layout and try again.",
        );
      });
      return;
    }
    deps.localBusy.set(true);
    try {
      void SigoScratch.openAsPane()
        .catch((error: unknown) => {
          reportActionFailure(
            error,
            "Could not open Scratch as a pane. Check the layout and try again.",
          );
        })
        .finally(() => deps.localBusy.set(false));
    } catch (error: unknown) {
      deps.localBusy.set(false);
      reportActionFailure(
        error,
        "Could not open Scratch as a pane. Check the layout and try again.",
      );
    }
  };
  const handleClose = () => {
    if (deps.overrides?.close) {
      deps.overrides.close();
      return;
    }
    invokeScratchCommand(() => SigoScratch.close(), "Could not hide Scratch. Try again.");
  };
  const handleToggleZoom = () => {
    setFocusTarget("scratch-header");
    if (deps.overrides?.toggleZoom) {
      deps.overrides.toggleZoom();
      return;
    }
    invokeScratchCommand(() => SigoScratch.toggleZoom(), "Could not resize Scratch. Try again.");
  };
  const handleRetry = () => {
    if (deps.overrides?.retry) {
      deps.overrides.retry();
      return;
    }
    invokeScratchCommand(() => SigoScratch.retry(), "Could not retry Scratch. Try again.");
  };
  const handleDismissError = () => {
    if (deps.overrides?.dismissError) {
      deps.overrides.dismissError();
      return;
    }
    invokeScratchCommand(
      () => SigoScratch.dismissError(),
      "Could not dismiss the Scratch notice. Try again.",
    );
  };
  return {
    setFocusTarget,
    focusTerminalSurface,
    focusScratchInput,
    handleOpenAsPane,
    handleClose,
    handleToggleZoom,
    handleRetry,
    handleDismissError,
  };
}

export type ScratchSheetActions = ReturnType<typeof createScratchSheetActions>;
