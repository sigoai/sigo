// When Spaces polling should run (SIGO-195 review A9): besides being in the foreground, docked Spaces must be expanded;
// stop re-reading layouts every 5s once Spaces is collapsed on wide screens. Narrow screens still check whether root Home tabs are visible.

export function computersPollingActive({
  foreground,
  split,
  computersOpen,
  tab,
  showHome,
}: {
  foreground: boolean;
  /** Two-column split layout on wide screens (iPad). */
  split: boolean;
  /** Whether the Spaces section is expanded on wide screens. */
  computersOpen: boolean;
  tab: "inbox" | "bots" | "computers";
  /** Narrow screens: whether root Home tabs are visible (no detail screen pushed). */
  showHome: boolean;
}): boolean {
  const visible = split ? computersOpen : tab === "computers" && showHome;
  return foreground && visible;
}
