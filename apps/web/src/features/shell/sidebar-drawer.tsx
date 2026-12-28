import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { PanelLeft } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { z } from "zod";

import { cn } from "../../ui/index.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { resolveShellLayout, type ShellLayout } from "./shell-layout.ts";
import { iconButtonClass } from "./sidebar/sidebar-row.ts";
import { useViewportWidth } from "./viewport-width.ts";

const sidebarFoldedStore = createPersistedStore({
  key: { name: "sigo:sidebar-folded", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.boolean(),
  defaultValue: false,
  decode: (raw: string) => raw === "true",
  encode: String,
  register: true,
});

export interface SidebarDrawer {
  readonly layout: ShellLayout;
  readonly toggleRef: RefObject<HTMLButtonElement | null>;
  readonly toggle: () => void;
  /** Shows the sidebar when it is folded. */
  readonly show: () => void;
  /** Closes the sidebar that lies over the page. */
  readonly close: () => void;
  /** A row was chosen: the same, but the page goes on from here. */
  readonly choose: () => void;
  readonly sidebarRef: RefObject<HTMLElement | null>;
  readonly pageRef: RefObject<HTMLDivElement | null>;
}

/** Folds the sidebar of a wide window, and opens it over the page of a narrow one (rule M15). */
export function useSidebarDrawer(
  /** The address of the page; a new one closes the drawer, because a row was chosen. */
  href: string,
): SidebarDrawer {
  const width = useViewportWidth();
  const folded = useStore(sidebarFoldedStore, (value) => value);
  const [drawer, setDrawer] = useState({ href, open: false });
  if (drawer.href !== href) setDrawer({ href, open: false });
  const drawerOpen = drawer.open && drawer.href === href;
  const layout = resolveShellLayout({ width, folded, drawerOpen });
  const narrow = resolveShellLayout({ width, folded: false, drawerOpen: false }).sidebar;
  const toggleRef = useRef<HTMLButtonElement | null>(null);

  function toggle() {
    if (narrow === "folded") {
      setDrawer({ href, open: !drawerOpen });
      return;
    }
    try {
      sidebarFoldedStore.setState(!folded);
    } catch {
      // Without storage the choice lasts as long as the page.
    }
  }
  function show() {
    if (layout.sidebar === "folded") toggle();
  }
  function close() {
    setDrawer({ href, open: false });
    toggleRef.current?.focus();
  }
  function choose() {
    if (drawerOpen) setDrawer({ href, open: false });
  }
  useShortcut("toggle-sidebar", toggle);

  const over = layout.sidebar === "over";
  useEffect(() => {
    if (!over) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setDrawer((current) => ({ ...current, open: false }));
      toggleRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [over]);

  // The row that was pressed is hidden with the drawer, so the focus moves on to the page. A dialog
  // that opened, or the sidebar button, has it already.
  const sidebarRef = useRef<HTMLElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!over) return;
    const sidebar = sidebarRef.current;
    const page = pageRef.current;
    return () => {
      const { activeElement } = document;
      if (activeElement === document.body || sidebar?.contains(activeElement)) page?.focus();
    };
  }, [over]);

  return { layout, toggleRef, sidebarRef, pageRef, toggle, show, close, choose };
}

/** One button at a fixed place of each layout, so it keeps the focus when it is pressed. */
export function SidebarToggle({
  ref,
  open,
  needsYou,
  onToggle,
}: {
  ref: RefObject<HTMLButtonElement | null>;
  open: boolean;
  /** Something in the sidebar waits for the person; said here while it is folded (rule M15). */
  needsYou: boolean;
  onToggle: () => void;
}) {
  const waiting = needsYou && !open;
  let label = open ? "Hide sidebar" : "Show sidebar";
  if (waiting) label = "Show sidebar, something needs you";
  return (
    <button
      ref={ref}
      type="button"
      data-sidebar-toggle=""
      aria-label={label}
      aria-expanded={open}
      title={label}
      onClick={onToggle}
      className={cn(iconButtonClass, "workbench-sidebar-toggle")}
    >
      <PanelLeft aria-hidden="true" className="size-4" />
      {waiting && (
        <span
          aria-hidden="true"
          data-slot="sidebar-needs-you"
          className="absolute top-1 right-1 size-1.5 rounded-capsule bg-status-attention"
        />
      )}
    </button>
  );
}
