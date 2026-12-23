import { effect, reduceMotion, signal, Text, View } from "nsh";

/** Canonical 10-frame Braille spinner sequence (`3 FPS`, Decision 0008). */
export const BRAILLE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
export const BRAILLE_TICK_MS = 333;

const sharedClockFrame = signal(0);
let activeSpinnerSubscribers = 0;
let clockTimer: ReturnType<typeof setInterval> | null = null;

function startSharedClock(): void {
  if (clockTimer !== null) return;
  clockTimer = setInterval(() => {
    sharedClockFrame.set((sharedClockFrame() + 1) % BRAILLE_FRAMES.length);
  }, BRAILLE_TICK_MS);
}

function stopSharedClock(): void {
  if (clockTimer === null) return;
  clearInterval(clockTimer);
  clockTimer = null;
}

/** Acquires a reference to the shared 3 FPS Braille spinner clock; returns a release callback. */
export function acquireBrailleClock(): () => void {
  activeSpinnerSubscribers += 1;
  if (activeSpinnerSubscribers === 1) {
    startSharedClock();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeSpinnerSubscribers = Math.max(0, activeSpinnerSubscribers - 1);
    if (activeSpinnerSubscribers === 0) {
      stopSharedClock();
    }
  };
}

/** Returns the current Braille glyph for the shared 3 FPS spinner clock. */
export function currentBrailleGlyph(): string {
  return BRAILLE_FRAMES[sharedClockFrame() % BRAILLE_FRAMES.length] ?? BRAILLE_FRAMES[0];
}

/** Advances the shared clock by one frame (deterministic test helper). */
export function stepBrailleClockForTest(): void {
  sharedClockFrame.set((sharedClockFrame() + 1) % BRAILLE_FRAMES.length);
}

/** Returns the current shared clock subscriber count (test helper). */
export function getBrailleClockSubscribersForTest(): number {
  return activeSpinnerSubscribers;
}

export type CanonicalAgentStatus = "Needs you" | "Error" | "Done" | "In progress" | "Idle";

export interface StatusIndicatorProps {
  /** Canonical agent state (`Needs you`, `Error`, `Done`, `In progress`, `Idle`). */
  readonly state: string | null | undefined;
  /** Optional override for reduced motion in deterministic fixtures/tests. */
  readonly reducedMotionOverride?: boolean;
  /** When true, always renders a 6px dot (used for aggregated Space/worktree dots). */
  readonly dotOnly?: boolean;
  /** Gray work mark, for the sidebar and Home, where red is the only color (decision 0168). */
  readonly quiet?: boolean;
  readonly testID?: string;
}

/** The 7px red dot: something needs you (decision 0168). */
export function AttentionDot(props: {
  readonly accessibilityLabel?: string;
  readonly class?: string;
  readonly testID?: string;
}) {
  return (
    <View
      {...(props.testID !== undefined && { testID: props.testID })}
      accessible={true}
      role="image"
      accessibilityLabel={props.accessibilityLabel ?? "Needs you"}
      class={`w-[7px] h-[7px] shrink-0 rounded-(--radius-capsule) bg-status-attention ${props.class ?? ""}`}
      style={{ pointerEvents: "none" }}
    />
  );
}

/**
 * Canonical status indicator mapped strictly from `AgentState` (Decision 0008).
 *
 * - `Needs you` / `Error`: 6px attention dot (`bg-status-attention`)
 * - `Done`: 6px completion dot (`bg-status-done`)
 * - `In progress`: shared-clock 3 FPS Braille spinner (`text-status-active`), falling back to a
 *   solid 6px dot (`bg-status-active`) under Reduce Motion or when `dotOnly` is set.
 * - `Idle` / empty: renders nothing.
 */
export function StatusIndicator(props: StatusIndicatorProps) {
  effect(() => {
    const isWorking = props.state === "In progress";
    const reduced = props.reducedMotionOverride ?? reduceMotion();
    if (!isWorking || reduced || props.dotOnly) return;
    return acquireBrailleClock();
  });

  return (
    <>
      {() => {
        const state = props.state;
        if (!state || state === "Idle") return null;

        if (state === "Needs you" || state === "Error") {
          return (
            <View
              {...(props.testID !== undefined && { testID: props.testID })}
              accessible={true}
              role="image"
              accessibilityLabel={state}
              class="w-[6px] h-[6px] shrink-0 rounded-(--radius-capsule) bg-status-attention"
            />
          );
        }

        if (state === "Done") {
          return (
            <View
              {...(props.testID !== undefined && { testID: props.testID })}
              accessible={true}
              role="image"
              accessibilityLabel="Done"
              class="w-[6px] h-[6px] shrink-0 rounded-(--radius-capsule) bg-status-done"
            />
          );
        }

        if (state === "In progress") {
          const reduced = props.reducedMotionOverride ?? reduceMotion();
          if (reduced || props.dotOnly) {
            return (
              <View
                {...(props.testID !== undefined && { testID: props.testID })}
                accessible={true}
                role="image"
                accessibilityLabel="In progress"
                class={
                  props.quiet
                    ? "w-[6px] h-[6px] shrink-0 rounded-(--radius-capsule) bg-fg-subtle"
                    : "w-[6px] h-[6px] shrink-0 rounded-(--radius-capsule) bg-status-active"
                }
              />
            );
          }
          return (
            <Text
              {...(props.testID !== undefined && { testID: props.testID })}
              accessible={true}
              role="image"
              accessibilityLabel="In progress"
              class={
                props.quiet
                  ? "text-(--text-caption) leading-none text-fg-subtle select-none"
                  : "text-(--text-caption) leading-none text-status-active select-none"
              }
            >
              {() => currentBrailleGlyph()}
            </Text>
          );
        }

        return null;
      }}
    </>
  );
}
