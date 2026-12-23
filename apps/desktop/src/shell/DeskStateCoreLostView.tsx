import { type Accessor, computed } from "nsh";

import { Notice } from "../ui/index.ts";

export type CoreLostPhase = "connected" | "grace" | "reconnecting" | "warning";

export interface DeskStateCoreLostViewProps {
  readonly phase: CoreLostPhase | Accessor<CoreLostPhase>;
  readonly onRetry?: () => void;
}

/**
 * The terminals of this computer stopped answering (`DeskStateCoreLost.dc.html`, SIGO-1104).
 *
 * One notice over the dimmed panes; the sidebar stays mounted and usable. Which core it is and how
 * to choose another is in Settings.
 */
export function DeskStateCoreLostView(props: DeskStateCoreLostViewProps) {
  const phase = computed<CoreLostPhase>(() =>
    typeof props.phase === "function" ? props.phase() : props.phase,
  );
  return (
    <>
      {() => {
        const current = phase();
        if (current === "reconnecting") {
          return (
            <Notice
              testID="desktop-core-reconnecting"
              text="Reconnecting to your terminals…"
              busy
            />
          );
        }
        if (current !== "warning") return null;
        return (
          <Notice
            testID="desktop-core-lost-warning"
            text="Your terminals do not answer"
            detail="Your agents may still be running. What you see is from before."
            failed
            action={{
              label: "Reconnect",
              testID: "desktop-core-lost-retry",
              onPress: () => props.onRetry?.(),
            }}
          />
        );
      }}
    </>
  );
}
