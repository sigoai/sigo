import { lazy, Suspense } from "react";

// Metro collects static imports even when JSX is guarded by __DEV__. The marks take room from the page, so a development
// build shows them only when Metro was started with EXPO_PUBLIC_SIGO_RELAY_TIMING=1.
const Overlay =
  __DEV__ && process.env["EXPO_PUBLIC_SIGO_RELAY_TIMING"] === "1"
    ? lazy(() =>
        import("./relay-timing-overlay.tsx").then(({ RelayTimingOverlay }) => ({
          default: RelayTimingOverlay,
        })),
      )
    : undefined;

export function DevRelayTiming({ environmentId }: { environmentId: string }) {
  if (!Overlay) return null;
  return (
    <Suspense fallback={null}>
      <Overlay environmentId={environmentId} />
    </Suspense>
  );
}
