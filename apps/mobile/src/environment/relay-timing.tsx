import { lazy, Suspense } from "react";

// Metro collects static imports even when JSX is guarded by __DEV__.
const Overlay = __DEV__
  ? lazy(() =>
      import("./relay-timing-overlay.tsx").then(({ RelayTimingOverlay }) => ({
        default: RelayTimingOverlay,
      })),
    )
  : undefined;

export function DevRelayTiming({ environmentId }: { environmentId: string }) {
  if (!__DEV__ || !Overlay) return null;
  return (
    <Suspense fallback={null}>
      <Overlay environmentId={environmentId} />
    </Suspense>
  );
}
