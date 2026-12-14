import { useRef, useState } from "react";

import { Button } from "../../ui/index.ts";
import { useShortcut } from "./shortcuts.ts";
import {
  TerminalViewport,
  type AttachTerminalViewport,
  type HistoryScrollAction,
  type TerminalViewportMode,
  type TerminalViewportState,
} from "./terminal-viewport.ts";

/** Delegate the terminal instance and DOM to TerminalViewport; React only renders display mode and jump-to-latest controls. */
export function useTerminalViewport(registered: boolean, target: string, responsiveFit = false) {
  const host = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const manager = useRef<TerminalViewport | null>(null);
  const fittedScale = useRef<number>(undefined);
  const [state, setState] = useState<TerminalViewportState>({
    original: true,
    canFit: false,
    reviewing: false,
    historyScrollBlocked: undefined,
    canScrollUp: false,
    canScrollDown: false,
    atHistoryTop: false,
    historyTrimmed: false,
  });

  function scroll(action: HistoryScrollAction) {
    const current = manager.current;
    return current ? current.scrollHistory(action) : false;
  }
  function availableNow(action: HistoryScrollAction) {
    return manager.current?.canScrollHistory(action) ?? false;
  }

  const up = { registered, target, viewport, available: state.canScrollUp };
  const down = { registered, target, viewport, available: state.canScrollDown };
  useShortcut("scroll-page-up", () => scroll("scroll-page-up"), {
    ...up,
    availableNow: () => availableNow("scroll-page-up"),
  });
  useShortcut("scroll-page-down", () => scroll("scroll-page-down"), {
    ...down,
    availableNow: () => availableNow("scroll-page-down"),
  });
  useShortcut("scroll-top", () => scroll("scroll-top"), {
    ...up,
    availableNow: () => availableNow("scroll-top"),
  });
  useShortcut("scroll-bottom", () => scroll("scroll-bottom"), {
    ...down,
    availableNow: () => availableNow("scroll-bottom"),
  });

  const attach: AttachTerminalViewport = (terminal, historyRows, ownsGrid) => {
    manager.current?.dispose();
    if (!viewport.current || !host.current) return;
    const current = new TerminalViewport(
      viewport.current,
      host.current,
      terminal,
      fittedScale.current,
      setState,
      historyRows,
      ownsGrid,
      responsiveFit,
    );
    manager.current = current;
    return {
      rememberReflow: (cols) => current.rememberReflow(cols),
      historySynced: () => current.historySynced(),
      commitGrid(original) {
        if (original) fittedScale.current = current.setMode("original");
        else current.commitGrid();
      },
      reveal: () => current.reveal(),
      screenScale: () => current.screenScale(),
      dispose() {
        current.dispose();
        if (manager.current === current) manager.current = null;
      },
    };
  };

  function selectMode(mode: TerminalViewportMode) {
    const current = manager.current;
    fittedScale.current = current?.setMode(mode);
    current?.focusAfterModeChange();
  }

  const controls = (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-end gap-2 px-4">
      {state.reviewing && (
        <Button
          type="button"
          variant="float"
          size="small"
          className="pointer-events-auto"
          onClick={() => manager.current?.latest()}
        >
          Jump to latest
        </Button>
      )}
      {(state.canFit || !state.original) && (
        <Button
          type="button"
          variant="float"
          size="small"
          className="pointer-events-auto"
          aria-pressed={!state.original}
          title="Adjusts local view only without resizing the terminal; Shift+scroll to pan"
          onClick={() => selectMode("fit")}
        >
          Fit view
        </Button>
      )}
      {!state.original && (
        <Button
          type="button"
          variant="float"
          size="small"
          className="pointer-events-auto"
          onClick={() => selectMode("original")}
        >
          Actual size
        </Button>
      )}
    </div>
  );
  return {
    host,
    viewport,
    attach,
    controls,
    atHistoryTop: state.atHistoryTop,
    historyTrimmed: state.historyTrimmed,
  };
}
