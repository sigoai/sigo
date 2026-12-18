import type { Scope } from "@sigo/commands";
import { useStore } from "@sigo/state/react";
import { useLocation } from "@tanstack/react-router";
import { createContext, useContext, useRef, useLayoutEffect, type ReactNode } from "react";

import { OverlayFocusContext } from "../shell/focus-return-context.ts";
import { captureFocus as activeFocus } from "./focus-return.ts";
import { flushPaletteVisit } from "./palette-memory-sync.tsx";
import { captureTerminalCommands } from "./shortcut-registry.ts";
import { useShortcutTargets } from "./shortcuts.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";

interface WorkbenchOverlays {
  paletteOpen: boolean;
  paletteGeneration: number;
  /** Scope the current palette opened in; the root when absent. */
  paletteScope: Scope | undefined;
  paletteUnavailable: string | undefined;
  openPalette(this: void, scope?: Scope): void | false;
  closePalette(this: void): void;
  paletteOpenedFromInput(this: void): boolean;
  captureFocus(this: void, preferred?: HTMLElement | null): number;
  ownsFocus(this: void, generation: number): boolean;
  forgetFocus(this: void, generation: number): void;
  restoreFocus(this: void, generation: number, fallback?: () => void): void;
}

const OverlayContext = createContext<WorkbenchOverlays | null>(null);

export function WorkbenchOverlaysProvider({ children }: { children: ReactNode }) {
  const stores = useWorkbenchStores();
  const { chromeStore, attachments, setOverlayFocus } = stores;
  const palette = useStore(chromeStore, ({ palette }) => palette);
  const location = useLocation({
    select: ({ pathname, search: { settings: _settings, ...workbench } }) =>
      JSON.stringify([pathname, workbench]),
  });
  const paletteOpen = !!palette?.open && palette.location === location;
  useLayoutEffect(() => {
    if (palette?.open && !paletteOpen && chromeStore.getState().palette === palette) {
      chromeStore.setState({ palette: { ...palette, open: false, terminalCommands: undefined } });
    }
  }, [chromeStore, palette, paletteOpen]);
  const targets = useShortcutTargets();
  const paletteUnavailable = targets.get("command-palette")?.available
    ? undefined
    : "This computer's terminal directory is not available yet";
  const sequence = useRef(0);
  function captureFocus(preferred?: HTMLElement | null): number {
    const generation = ++sequence.current;
    const target = attachments.overlayFocus
      ? attachments.overlayFocus.target
      : (preferred ?? activeFocus());
    const input =
      attachments.overlayFocus?.input ?? !!target?.closest("[data-terminal-input-active]");
    setOverlayFocus({ generation, target, input });
    return generation;
  }

  function ownsFocus(generation: number): boolean {
    return attachments.overlayFocus?.generation === generation;
  }

  function forgetFocus(generation: number) {
    if (ownsFocus(generation)) setOverlayFocus(undefined);
  }

  function restoreFocus(generation: number, fallback?: () => void) {
    const focus = attachments.overlayFocus;
    if (focus?.generation !== generation) return;
    const { target } = focus;
    setOverlayFocus(undefined);
    const active = activeFocus();
    // When choosing an action like rename, that action moves focus to its own control.
    if (
      active &&
      active !== target &&
      !active.closest(
        '[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"]',
      )
    )
      return;
    if (
      target?.isConnected &&
      target.getClientRects().length > 0 &&
      !target.closest('[role="menu"], [inert], [hidden]')
    ) {
      target.focus({ preventScroll: true });
    } else if (fallback) {
      fallback();
    } else {
      Array.from(attachments.root?.querySelectorAll<HTMLElement>("[data-palette-trigger]") ?? [])
        .find((element) => element.getClientRects().length > 0)
        ?.focus({ preventScroll: true });
    }
  }

  return (
    <OverlayFocusContext value={{ captureFocus, restoreFocus }}>
      <OverlayContext
        value={{
          paletteOpen,
          paletteGeneration: palette?.generation ?? 0,
          paletteScope: palette?.scope,
          paletteUnavailable,
          openPalette(this: void, scope?: Scope) {
            if (paletteUnavailable) return false;
            // A destination still settling counts before the palette reads Recent.
            flushPaletteVisit();
            chromeStore.setState({
              palette: {
                location,
                generation: captureFocus(),
                open: true,
                scope,
                terminalCommands: captureTerminalCommands(activeFocus(), stores),
              },
            });
          },
          closePalette: () => {
            const current = chromeStore.getState().palette;
            if (current?.open)
              chromeStore.setState({
                palette: { ...current, open: false, terminalCommands: undefined },
              });
          },
          paletteOpenedFromInput: () => attachments.overlayFocus?.input === true,
          captureFocus,
          ownsFocus,
          forgetFocus,
          restoreFocus,
        }}
      >
        {children}
      </OverlayContext>
    </OverlayFocusContext>
  );
}

export function useWorkbenchOverlays() {
  const overlays = useContext(OverlayContext);
  if (!overlays) throw new Error("Workbench overlays are not mounted");
  return overlays;
}
