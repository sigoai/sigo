import * as React from "react";

// Default mount point for overlay portals. Defaults to null => Radix falls back to document.body.
const PortalContainerContext = React.createContext<HTMLElement | null>(null);

function PortalContainerProvider({
  container,
  children,
}: {
  container: HTMLElement | null;
  children?: React.ReactNode;
}) {
  return (
    <PortalContainerContext.Provider value={container}>{children}</PortalContainerContext.Provider>
  );
}

/** Returns default portal mount point for overlays; returns undefined so Radix falls back to body. */
function usePortalContainer(): HTMLElement | undefined {
  return React.useContext(PortalContainerContext) ?? undefined;
}

// Each mount point acts as its own "document": when multiple stages sit side by side on one board, modal stacking stays isolated per stage.
const scopeIds = new WeakMap<HTMLElement, number>();
let nextScopeId = 1;

/** Stable ID for a mount point; defaults (portaled to body) to "body". Used to partition modal stacks per mount point. */
function portalScopeId(container: HTMLElement | null | undefined): string {
  if (!container) return "body";
  let id = scopeIds.get(container);
  if (id === undefined) {
    id = nextScopeId++;
    scopeIds.set(container, id);
  }
  return `container-${id}`;
}

export { PortalContainerProvider, portalScopeId, usePortalContainer };
