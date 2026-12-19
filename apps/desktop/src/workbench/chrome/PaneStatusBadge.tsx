import { type Accessor, cleanup, signal, Text, View } from "nsh";

import { Icon } from "../../ui/index.ts";
import { BRAILLE_SPINNER_FRAMES, BRAILLE_SPINNER_INTERVAL_MS } from "./pane-chrome-model.ts";

/**
 * Shared 3 FPS Braille frame clock for all `In progress` pane status indicators
 * (ADR-0049 section 7, decision 0008). Runs only while at least one active spinner is mounted.
 */
const sharedSpinnerFrame = signal(0);
let activeSpinnerCount = 0;
let sharedSpinnerTimer: ReturnType<typeof setInterval> | undefined;

function subscribeSpinnerClock(): () => void {
  activeSpinnerCount += 1;
  if (activeSpinnerCount === 1 && sharedSpinnerTimer === undefined) {
    sharedSpinnerTimer = setInterval(() => {
      sharedSpinnerFrame.set((sharedSpinnerFrame() + 1) % BRAILLE_SPINNER_FRAMES.length);
    }, BRAILLE_SPINNER_INTERVAL_MS);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeSpinnerCount = Math.max(0, activeSpinnerCount - 1);
    if (activeSpinnerCount === 0 && sharedSpinnerTimer !== undefined) {
      clearInterval(sharedSpinnerTimer);
      sharedSpinnerTimer = undefined;
    }
  };
}

function BrailleSpinner(props: { readonly reducedMotion: Accessor<boolean> }) {
  const unsubscribe = subscribeSpinnerClock();
  cleanup(unsubscribe);

  return (
    <View
      role="status"
      accessible={true}
      accessibilityLabel="In progress"
      class="items-center justify-center w-3.5 h-3.5 shrink-0"
    >
      {() =>
        props.reducedMotion() ? (
          // oxlint-disable-next-line sigo/blue-in-progress-only -- Canonical status indicator mapping In progress to status-active (decision 0008).
          <View class="w-1.5 h-1.5 rounded-full bg-status-active" />
        ) : (
          // oxlint-disable-next-line sigo/blue-in-progress-only -- Canonical status indicator mapping In progress to status-active (decision 0008).
          <Text class="text-(--text-caption) text-status-active select-none">
            {BRAILLE_SPINNER_FRAMES[sharedSpinnerFrame()] ?? BRAILLE_SPINNER_FRAMES[0]}
          </Text>
        )
      }
    </View>
  );
}

export interface PaneStatusBadgeProps {
  readonly paneId: string;
  readonly agentState: Accessor<string | null | undefined>;
  readonly exited: Accessor<boolean>;
  readonly offline: Accessor<boolean>;
  readonly reducedMotion: Accessor<boolean>;
}

/**
 * Real Inbox-backed status badge rendered in the 32px pane header (`PaneCard.dc.html`):
 * - Offline: hollow circle
 * - Exited / Error: red exit icon
 * - Needs you: red dot
 * - In progress: shared 3 FPS Braille spinner (static dot under Reduce Motion)
 * - Done / Idle: quiet (no indicator)
 */
export function PaneStatusBadge(props: PaneStatusBadgeProps) {
  return (
    <View testID={`pane-agent-state-${props.paneId}`} class="flex-row items-center shrink-0">
      {() => {
        if (props.offline()) {
          return (
            <View
              testID={`pane-status-offline-${props.paneId}`}
              role="status"
              accessible={true}
              accessibilityLabel="Computer offline"
              class="w-2 h-2 rounded-full border border-fg-subtle shrink-0"
            />
          );
        }
        const state = props.agentState();
        if (props.exited() || state === "Error") {
          return (
            <View testID={`pane-status-exited-${props.paneId}`} class="shrink-0">
              <Icon
                name="circle-x"
                size="xs"
                tone="danger"
                accessibilityLabel={props.exited() ? "Process exited" : "Error"}
              />
            </View>
          );
        }
        if (state === "Needs you") {
          return (
            <View
              testID={`pane-status-attention-${props.paneId}`}
              role="status"
              accessible={true}
              accessibilityLabel="Needs you"
              class="w-2 h-2 rounded-full bg-status-attention shrink-0"
            />
          );
        }
        if (state === "In progress") {
          return (
            <View testID={`pane-status-active-${props.paneId}`} class="shrink-0">
              <BrailleSpinner reducedMotion={props.reducedMotion} />
            </View>
          );
        }
        return null;
      }}
    </View>
  );
}
