import { useLocation, useNavigate } from "@tanstack/react-router";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";

import { closeSettingsLink } from "../settings/settings-links.ts";
import { captureFocus as activeFocus } from "./focus-return.ts";
import { useShortcutTargets } from "./shortcuts.ts";

interface WorkbenchOverlays {
  paletteOpen: boolean;
  paletteGeneration: number;
  paletteUnavailable: string | undefined;
  openPalette(this: void, fromSettings?: boolean): void | false;
  closePalette(this: void): void;
  paletteOpenedFromInput(this: void): boolean;
  captureFocus(this: void, preferred?: HTMLElement | null): number;
  ownsFocus(this: void, generation: number): boolean;
  forgetFocus(this: void, generation: number): void;
  restoreFocus(this: void, generation: number, fallback?: () => void): void;
}

interface PaletteState {
  location: string;
  generation: number;
  open: boolean;
}

const OverlayContext = createContext<WorkbenchOverlays | null>(null);

export function WorkbenchOverlaysProvider({ children }: { children: ReactNode }) {
  const [palette, setPalette] = useState<PaletteState>();
  const location = useLocation({
    select: ({ pathname, search: { settings: _settings, ...workspace } }) =>
      JSON.stringify([pathname, workspace]),
  });
  const paletteOpen = !!palette?.open && palette.location === location;
  if (palette?.open && !paletteOpen) setPalette({ ...palette, open: false });
  const navigate = useNavigate();
  const targets = useShortcutTargets();
  // Palette mounts with the sidebar. Confirm the palette trigger is available before closing Settings so Settings stays open while awaiting approval or without a directory.
  const paletteUnavailable = targets.get("command-palette")?.available
    ? undefined
    : "This computer's terminal directory is not available yet";
  const sequence = useRef(0);
  const returnFocus = useRef<
    { generation: number; target: HTMLElement | null; input: boolean } | undefined
  >(undefined);

  function captureFocus(preferred?: HTMLElement | null): number {
    const generation = ++sequence.current;
    const target = returnFocus.current ? returnFocus.current.target : (preferred ?? activeFocus());
    const input = returnFocus.current?.input ?? !!target?.closest("[data-terminal-input-active]");
    returnFocus.current = { generation, target, input };
    return generation;
  }

  function ownsFocus(generation: number): boolean {
    return returnFocus.current?.generation === generation;
  }

  function forgetFocus(generation: number) {
    if (ownsFocus(generation)) returnFocus.current = undefined;
  }

  function restoreFocus(generation: number, fallback?: () => void) {
    const focus = returnFocus.current;
    if (focus?.generation !== generation) return;
    const { target } = focus;
    returnFocus.current = undefined;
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
      Array.from(document.querySelectorAll<HTMLElement>("[data-palette-trigger]"))
        .find((element) => element.getClientRects().length > 0)
        ?.focus({ preventScroll: true });
    }
  }

  return (
    <OverlayContext
      value={{
        paletteOpen,
        paletteGeneration: palette?.generation ?? 0,
        paletteUnavailable,
        openPalette(this: void, fromSettings = false) {
          if (paletteUnavailable) return false;
          setPalette({ location, generation: captureFocus(), open: true });
          if (fromSettings) void navigate(closeSettingsLink(true));
        },
        closePalette: () =>
          setPalette((current) => (current?.open ? { ...current, open: false } : current)),
        paletteOpenedFromInput: () => returnFocus.current?.input === true,
        captureFocus,
        ownsFocus,
        forgetFocus,
        restoreFocus,
      }}
    >
      {children}
    </OverlayContext>
  );
}

export function useWorkbenchOverlays() {
  const overlays = useContext(OverlayContext);
  if (!overlays) throw new Error("Workbench overlays are not mounted");
  return overlays;
}
