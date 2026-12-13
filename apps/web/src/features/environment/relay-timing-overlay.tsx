import { getPhases, subscribePhases } from "@sigo/relay/client";
// oxlint-disable-next-line sigo/state -- Relay timing is a React-free diagnostics stream shared with non-UI clients.
import { useSyncExternalStore } from "react";

export function RelayTimingOverlay({ environmentId }: { environmentId: string }) {
  const marks = useSyncExternalStore(
    (changed) => subscribePhases(environmentId, changed),
    () => getPhases(environmentId),
  );
  if (marks.length === 0) return null;
  return (
    <aside
      aria-label="Relay timing"
      data-testid="RelayTimingOverlay"
      data-environment={environmentId}
      className="pointer-events-none fixed right-3 bottom-3 z-50 rounded-row bg-surface-terminal p-2 font-mono text-caption text-fg-terminal"
    >
      <dl>
        {marks.map(({ phase, at }) => (
          <div key={phase} className="flex justify-between gap-3" data-phase={phase} data-at={at}>
            <dt>{phase}</dt>
            <dd>{Math.round(at)} ms</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
