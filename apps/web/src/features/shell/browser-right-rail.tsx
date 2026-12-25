import { rightPanelCommandTitle } from "@sigo/commands";
import { useStore } from "@sigo/state/react";
import { PanelRight } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type Ref } from "react";

import { Button } from "../../ui/index.ts";
import { filesRailTab } from "../files/files-rail-store.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";
import { filesRailOpenStore, type FilesRailController } from "./right-rail-context.ts";
import { ONE_PANE_BELOW_PX } from "./shell-layout.ts";
import { useViewportWidth } from "./viewport-width.ts";

/** The 264px card of the DeskFiles board, and the space beside it. */
const FILES_WIDTH = 272;

/** The right rail of the browser shell: the files of the Space in front. */
export function useBrowserRightRail(
  /** A Space is in front, so its files can be beside it. */
  available: boolean,
) {
  const overlay = useViewportWidth() < ONE_PANE_BELOW_PX;
  const open = useStore(filesRailOpenStore, (saved) => saved) && available;
  const [hostElement, setHostElement] = useState<HTMLElement | null>(null);
  const toggleButtonRef = useRef<HTMLButtonElement>(null);

  const setOpen = (next: boolean) => {
    const focusInside = !next && hostElement?.contains(document.activeElement);
    try {
      filesRailOpenStore.setState(next);
    } catch {
      // The browser would not store it; the rail stays as it is.
    }
    if (focusInside) queueMicrotask(() => toggleButtonRef.current?.focus());
  };
  const toggle = () => setOpen(!open);
  const closeWithFocusReturn = () => {
    setOpen(false);
    queueMicrotask(() => toggleButtonRef.current?.focus());
  };

  useShortcut("toggle-right-panel", toggle, {
    available,
    registered: available,
    rightPanel: { surface: "files", open },
  });
  useShortcut(
    "show-changes",
    () => {
      filesRailTab.setState({ tab: "changes" });
      setOpen(true);
    },
    { available },
  );

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    closeWithFocusReturn();
  });
  useEffect(() => {
    if (!open || !overlay) return;
    const onKeyDown = (event: KeyboardEvent) => onEscape(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, overlay]);

  const width = `${FILES_WIDTH}px`;
  const shellStyle: CSSProperties & Record<`--shell-${string}`, string> = {
    "--shell-right-width": width,
    "--shell-right": open && !overlay ? width : "0px",
    "--shell-right-visual": open ? width : "0px",
    "--shell-right-progress": open ? "1" : "0",
    "--shell-right-layout-progress": open && !overlay ? "1" : "0",
    "--shell-right-opacity": open ? "1" : "0",
  };
  const controller: FilesRailController | null = available ? { open, overlay, setOpen } : null;

  return {
    available,
    open,
    overlay,
    shellStyle,
    controller,
    hostElement,
    setHostElement,
    toggleButtonRef,
    toggle,
    closeWithFocusReturn,
  };
}

export function BrowserRightRailChrome({
  open,
  overlay,
  hostRef,
  toggleRef,
  onToggle,
  onClose,
}: {
  readonly open: boolean;
  readonly overlay: boolean;
  readonly hostRef: Ref<HTMLDivElement>;
  readonly toggleRef: Ref<HTMLButtonElement>;
  readonly onToggle: () => void;
  readonly onClose: () => void;
}) {
  const label = rightPanelCommandTitle("files", open);
  return (
    <>
      <div data-slot="shell-right-anchor" className="workbench-anchor workbench-anchor-right">
        <Button
          ref={toggleRef}
          type="button"
          size="small"
          variant="ghost"
          aria-label={label}
          aria-pressed={open}
          title={label}
          data-right-rail-toggle=""
          className="size-7 p-0"
          onClick={onToggle}
        >
          <PanelRight className="size-4" />
        </Button>
      </div>
      {open && overlay && (
        <div
          data-slot="right-rail-scrim"
          className="workbench-right-rail-scrim"
          onClick={onClose}
        />
      )}
      <div data-slot="right-rail-track" className="workbench-right-rail-track">
        <div data-slot="right-rail-host" ref={hostRef} className="workbench-right-rail-inner" />
      </div>
    </>
  );
}
