import {
  Callout,
  DegradedNotice,
  ErrorCard,
  LoadingPanel,
  RetryRow,
  StatePanel,
} from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
// Gallery: composite pattern states -- callouts, panels, error and loading surfaces.
import type { GalleryEntry } from "../gallery-types.ts";

const CALLOUT_TONES = ["destructive", "warning", "accent", "neutral"] as const;

export const patternFeedbackStateEntries: readonly GalleryEntry[] = [
  {
    component: "Callout",
    states: [
      ...CALLOUT_TONES.map((tone) => ({
        label: `tone=${tone}`,
        render: () => (
          <Callout tone={tone} title="Computer offline">
            Terminals reconnect automatically once it comes back online.
          </Callout>
        ),
      })),
      {
        label: "Action + dismiss + size=sm",
        render: () => (
          <Callout
            tone="accent"
            size="sm"
            action={{ label: "Retry", onPress: noop }}
            onDismiss={noop}
            dismissLabel="Close"
          >
            1 request needs you.
          </Callout>
        ),
      },
    ],
  },
  {
    component: "StatePanel",
    states: [
      {
        label: "neutral",
        render: () => <StatePanel testID="gallery-state" message="No open terminals yet." />,
      },
      {
        label: "destructive + retry",
        render: () => (
          <StatePanel
            testID="gallery-state-error"
            tone="destructive"
            title="Unable to reach computer"
            message="Check whether the computer is online."
            onRetry={noop}
            size="sm"
          />
        ),
      },
    ],
  },
  {
    component: "ErrorCard",
    states: [
      {
        label: "variant=card",
        render: () => (
          <ErrorCard
            testID="gallery-error-card"
            variant="card"
            message="Failed to load"
            hint="Network disconnected."
            onRetry={noop}
          />
        ),
      },
      {
        label: "variant=plain, retrying",
        render: () => (
          <ErrorCard
            testID="gallery-error-plain"
            variant="plain"
            message="Failed to load"
            onRetry={noop}
            isRetrying
          />
        ),
      },
    ],
  },
  {
    component: "DegradedNotice",
    states: [
      {
        label: "No retry",
        render: () => (
          <DegradedNotice
            testID="gallery-degraded"
            message="Relay is slow; display may be delayed."
          />
        ),
      },
      {
        label: "With retry",
        render: () => (
          <DegradedNotice
            testID="gallery-degraded-retry"
            message="Some data failed to load."
            onRetry={noop}
            retryLabel="Retry"
          />
        ),
      },
    ],
  },
  {
    component: "RetryRow",
    states: [
      { label: "Default", render: () => <RetryRow onRetry={noop} /> },
      { label: "Retrying", render: () => <RetryRow onRetry={noop} isRetrying /> },
    ],
  },
  {
    component: "LoadingPanel",
    states: [{ label: "With label", render: () => <LoadingPanel label="Opening terminal…" /> }],
  },
];
