// Boundary notice at the top of local history (ADR-0028 "Local history", SIGO-301): herdr-core retains finite history,
// all of which is replayed locally on mount, so there is no earlier output to fetch above the top.
// Shown only while the viewport is parked at the top of history; does not intercept pointer events.
// Distinguish the two top states: if local history was not trimmed, the top is the earliest line core provided at mount;
// if the retention cap was reached, earlier output may have been trimmed locally.
interface HistoryBoundaryProps {
  readonly atTop: boolean;
  /** Local history line count reached the retention limit. */
  readonly trimmed: boolean;
}

export function TerminalHistoryBoundary({ atTop, trimmed }: HistoryBoundaryProps) {
  if (!atTop) return null;
  return (
    <p
      role="status"
      aria-live="polite"
      data-terminal-history-boundary={trimmed ? "trimmed" : "earliest"}
      className="pointer-events-none absolute top-2 left-1/2 z-10 -translate-x-1/2 rounded-capsule border border-line bg-surface-card px-2 py-1 text-label text-fg-muted shadow-lift"
    >
      {trimmed ? "Earlier output exceeded retention limit" : "Earliest available output"}
    </p>
  );
}
