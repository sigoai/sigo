import { type Accessor, effect } from "nsh";

/** Follows the focus; returns the panes that had it, the newest first. */
export function createPaneTrail(focused: Accessor<string>): () => readonly string[] {
  let trail: readonly string[] = [];
  effect(() => {
    const now = focused();
    if (now) trail = [now, ...trail.filter((paneId) => paneId !== now)].slice(0, 64);
  });
  return () => trail;
}
