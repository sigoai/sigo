import { useState } from "react";

// Persists Files rail open/closed state per device in localStorage, mirroring `useSidebarCollapsed`.

const FILES_RAIL_OPEN_KEY = "sigo:files-rail-open";

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(FILES_RAIL_OPEN_KEY) === "true";
  } catch {
    // Storage disabled: default to closed for this session.
    return false;
  }
}

export function useFilesRailOpen(): {
  readonly open: boolean;
  readonly toggle: () => void;
  readonly setOpen: (next: boolean) => void;
} {
  const [open, setOpenState] = useState(readStoredOpen);

  function setOpen(next: boolean): void {
    setOpenState(next);
    try {
      localStorage.setItem(FILES_RAIL_OPEN_KEY, String(next));
    } catch {
      // Persistence failure should not block toggling the rail in memory.
    }
  }

  function toggle(): void {
    setOpen(!open);
  }

  return { open, toggle, setOpen };
}
