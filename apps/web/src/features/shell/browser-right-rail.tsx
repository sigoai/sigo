import { rightPanelCommandTitle } from "@sigo/commands";
import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { PanelRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { z } from "zod";

import { Button } from "../../ui/index.ts";
import { filesRailTab } from "../files/files-rail-store.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import {
  botHomeRailOpenStore,
  filesRailOpenStore,
  matchesBotTarget,
  type BotRightRailController,
  type BotRightRailTarget,
  type FilesRailController,
  type RightRailHostValue,
} from "./right-rail-context.ts";
import { ONE_PANE_BELOW_PX } from "./shell-layout.ts";
import { useViewportWidth } from "./viewport-width.ts";

const DEFAULT_BOT_HOME_WIDTH = 340;
const MIN_BOT_HOME_WIDTH = 280;
const MAX_BOT_HOME_WIDTH = 480;
const NARROW_BREAKPOINT_PX = 720;
/** The 264px card of the DeskFiles board, and the space beside it. */
const FILES_WIDTH = 272;

const botHomeRailWidthStore = createPersistedStore({
  key: { name: "sigo:bot-home-rail-width", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.number().int().min(MIN_BOT_HOME_WIDTH).max(MAX_BOT_HOME_WIDTH),
  defaultValue: DEFAULT_BOT_HOME_WIDTH,
  decode: (raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed)
      ? Math.min(MAX_BOT_HOME_WIDTH, Math.max(MIN_BOT_HOME_WIDTH, parsed))
      : DEFAULT_BOT_HOME_WIDTH;
  },
  encode: String,
  register: true,
});

export interface BrowserRightRailChromeState {
  readonly profile: "bot-home" | "files" | "none";
  readonly open: boolean;
  readonly overlay: boolean;
  readonly narrow: boolean;
  readonly dragging: boolean;
  readonly shellStyle: CSSProperties;
  readonly hostValue: RightRailHostValue;
  readonly botController: BotRightRailController;
  readonly filesController: FilesRailController | null;
  readonly toggle: () => void;
  readonly closeWithFocusReturn: () => void;
  readonly handleResizeStart: (event: PointerEvent<HTMLDivElement>) => void;
  readonly handleResizeKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

export interface BrowserRightRailState extends BrowserRightRailChromeState {
  readonly setHostElement: (element: HTMLDivElement | null) => void;
  readonly toggleButtonRef: React.RefObject<HTMLButtonElement | null>;
}

export function useBrowserRightRail(
  activeBot: BotRightRailTarget | undefined,
  /** A Space is in front, so its files can be beside it. */
  files: boolean,
): BrowserRightRailState {
  const viewportWidth = useViewportWidth();
  const openStore = files ? filesRailOpenStore : botHomeRailOpenStore;
  const savedOpen = useStore(openStore, (value) => value);
  const savedWidth = useStore(botHomeRailWidthStore, (value) => value);
  const [hostElement, setHostElement] = useState<HTMLDivElement | null>(null);
  const [blockedTarget, setBlockedTarget] = useState<BotRightRailTarget | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const toggleButtonRef = useRef<HTMLButtonElement | null>(null);

  const isBlocked = activeBot !== undefined && matchesBotTarget(activeBot, blockedTarget);
  const botProfile = activeBot && !isBlocked ? "bot-home" : "none";
  const profile = files ? "files" : botProfile;
  const open = profile !== "none" && savedOpen;
  const overlay = viewportWidth < ONE_PANE_BELOW_PX;
  const narrow = viewportWidth <= NARROW_BREAKPOINT_PX;

  const setOpen = useCallback(
    (next: boolean) => {
      const focusInsideRail =
        !next &&
        hostElement !== null &&
        typeof document !== "undefined" &&
        document.activeElement instanceof Node &&
        hostElement.contains(document.activeElement);
      try {
        openStore.setState(next);
      } catch {
        // Keep state in memory when storage is unavailable.
      }
      if (focusInsideRail) {
        queueMicrotask(() => {
          toggleButtonRef.current?.focus();
        });
      }
    },
    [hostElement, openStore],
  );

  const toggle = useCallback(() => {
    setOpen(!openStore.getState());
  }, [setOpen, openStore]);

  useShortcut(
    "toggle-right-panel",
    () => {
      if (profile !== "none") toggle();
    },
    { available: profile !== "none", rightPanel: { surface: profile, open } },
  );
  useShortcut(
    "show-changes",
    () => {
      filesRailTab.setState({ tab: "changes" });
      setOpen(true);
    },
    { available: files, unavailableReason: "Open a Space first" },
  );

  const reportBlocked = useCallback((target: BotRightRailTarget, blocked: boolean) => {
    setBlockedTarget((current) => {
      if (blocked) return target;
      return matchesBotTarget(current, target) ? null : current;
    });
    return () => {
      setBlockedTarget((current) => (matchesBotTarget(current, target) ? null : current));
    };
  }, []);

  const closeWithFocusReturn = useCallback(() => {
    setOpen(false);
    queueMicrotask(() => {
      toggleButtonRef.current?.focus();
    });
  }, [setOpen]);

  useEffect(() => {
    if (!open || !overlay) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      closeWithFocusReturn();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, overlay, closeWithFocusReturn]);

  const botHomeWidth = narrow
    ? Math.min(DEFAULT_BOT_HOME_WIDTH, Math.max(260, viewportWidth - 48))
    : (dragWidth ?? savedWidth);
  const effectiveWidth = files ? FILES_WIDTH : botHomeWidth;

  const handleResizeStart = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (narrow || event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = dragWidth ?? savedWidth;
      setDragging(true);
      let latest = startWidth;
      const onMove = (moveEvent: globalThis.PointerEvent) => {
        latest = Math.min(
          MAX_BOT_HOME_WIDTH,
          Math.max(MIN_BOT_HOME_WIDTH, Math.round(startWidth + (startX - moveEvent.clientX))),
        );
        setDragWidth(latest);
      };
      const onUp = () => {
        setDragging(false);
        setDragWidth(null);
        try {
          botHomeRailWidthStore.setState(latest);
        } catch {
          // Ignore storage write failures.
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [dragWidth, narrow, savedWidth],
  );

  const handleResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (narrow) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const step = event.shiftKey ? 48 : 16;
      const delta = event.key === "ArrowLeft" ? step : -step;
      const current = botHomeRailWidthStore.getState();
      const next = Math.min(MAX_BOT_HOME_WIDTH, Math.max(MIN_BOT_HOME_WIDTH, current + delta));
      try {
        botHomeRailWidthStore.setState(next);
      } catch {
        // Ignore storage write failures.
      }
    },
    [narrow],
  );

  const phase = open ? (dragging ? "dragging" : "expanded") : "collapsed";
  const hostValue = useMemo<RightRailHostValue>(
    () => ({ hostElement, phase, insideShell: true }),
    [hostElement, phase],
  );
  const botController = useMemo<BotRightRailController>(
    () => ({ open, setOpen, toggle, reportBlocked }),
    [open, setOpen, toggle, reportBlocked],
  );

  const filesController = useMemo<FilesRailController | null>(
    () => (files ? { open, overlay, setOpen } : null),
    [files, open, overlay, setOpen],
  );

  const shellStyle = useMemo<CSSProperties>(
    () =>
      ({
        "--shell-right-width": `${effectiveWidth}px`,
        "--shell-right": open && !overlay ? `${effectiveWidth}px` : "0px",
        "--shell-right-visual": open ? `${effectiveWidth}px` : "0px",
        "--shell-right-progress": open ? "1" : "0",
        "--shell-right-layout-progress": open && !overlay ? "1" : "0",
        "--shell-right-opacity": open ? "1" : "0",
      }) as CSSProperties,
    [effectiveWidth, open, overlay],
  );

  return {
    profile,
    open,
    overlay,
    narrow,
    dragging,
    shellStyle,
    hostValue,
    botController,
    filesController,
    toggle,
    setHostElement,
    toggleButtonRef,
    closeWithFocusReturn,
    handleResizeStart,
    handleResizeKeyDown,
  };
}

export function BrowserRightRailChrome({
  rail,
  setHostElement,
  toggleButtonRef,
}: {
  readonly rail: BrowserRightRailChromeState;
  readonly setHostElement: (element: HTMLDivElement | null) => void;
  readonly toggleButtonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  if (rail.profile === "none") return null;
  const files = rail.profile === "files";
  const label = rightPanelCommandTitle(rail.profile, rail.open);
  return (
    <>
      <div data-slot="shell-right-anchor" className="workbench-anchor workbench-anchor-right">
        <Button
          ref={toggleButtonRef}
          type="button"
          size="small"
          variant="ghost"
          aria-label={label}
          aria-pressed={rail.open}
          title={label}
          data-right-rail-toggle=""
          className="size-7 p-0"
          onClick={rail.toggle}
        >
          <PanelRight className="size-4" />
        </Button>
      </div>
      {rail.open && rail.overlay && (
        <div
          data-slot="right-rail-scrim"
          className="workbench-right-rail-scrim"
          onClick={rail.closeWithFocusReturn}
        />
      )}
      <div data-slot="right-rail-track" className="workbench-right-rail-track">
        {!files && !rail.narrow && (
          <div
            data-slot="right-rail-resize-handle"
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize Bot home panel"
            className="workbench-right-rail-resize-handle"
            onPointerDown={rail.handleResizeStart}
            onKeyDown={rail.handleResizeKeyDown}
          />
        )}
        <div
          id={files ? undefined : "bot-home"}
          data-slot="right-rail-host"
          ref={setHostElement}
          className="workbench-right-rail-inner"
        />
      </div>
    </>
  );
}
