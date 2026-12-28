import { type Accessor, cleanup, computed, effect, signal } from "nsh";
import type { ComputerSnapshot } from "sigo-native";

import { Notice } from "../ui/index.ts";
import { formatLostAge } from "./core-log-format.ts";
import { CoreLogDialog, type LoadCoreLog } from "./CoreLogDialog.tsx";

export type CoreLostPhase = "connected" | "grace" | "reconnecting" | "warning";

/** How far the connection to the core of this computer is gone. A planned restart is not a loss. */
export function corePhaseOf(
  snapshot: Pick<ComputerSnapshot, "transport" | "corePhase"> | undefined,
): CoreLostPhase {
  if (!snapshot || snapshot.transport === "plannedRestart") return "connected";
  const { transport, corePhase } = snapshot;
  if (transport === "reconnecting" || corePhase === "reconnecting") return "reconnecting";
  return corePhase === "warning" || corePhase === "grace" ? corePhase : "connected";
}

export interface DeskStateCoreLostViewProps {
  readonly phase: CoreLostPhase | Accessor<CoreLostPhase>;
  readonly onReconnect: () => void;
  /** Reads the connection log each time `View connection log` opens it. */
  readonly onLoadCoreLog: LoadCoreLog;
  /** Starts with the connection log open, for fixtures. */
  readonly defaultLogOpen?: boolean;
}

const AGE_TICK_MS = 30_000;

function nowMs(): number {
  return Date.now();
}

/**
 * The one notice of the window while this computer's terminals do not answer
 * (`DeskStateCoreLost.dc.html`, rule M8). It floats over the dimmed panes; the sidebar stays usable.
 * Which core it is and how to choose another is in Settings.
 */
export function DeskStateCoreLostView(props: DeskStateCoreLostViewProps) {
  const phase = computed<CoreLostPhase>(() =>
    typeof props.phase === "function" ? props.phase() : props.phase,
  );
  const lost = computed(() => phase() !== "connected");
  // How long the panes have been standing still.
  const lostForMs = signal(0);
  effect(() => {
    if (!lost()) return;
    const since = nowMs();
    lostForMs.set(0);
    const timer = setInterval(() => lostForMs.set(nowMs() - since), AGE_TICK_MS);
    cleanup(() => clearInterval(timer));
  });
  // Kept outside the phase branch, so a reconnect does not close a log someone is reading.
  const logOpen = signal(props.defaultLogOpen ?? false);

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
            detail={`Your agents may still be running. What you see is from ${formatLostAge(lostForMs())}.`}
            failed
            link={{
              label: "View connection log",
              testID: "desktop-core-lost-view-log",
              onPress: () => logOpen.set(true),
            }}
            action={{
              label: "Reconnect",
              testID: "desktop-core-lost-reconnect",
              onPress: () => props.onReconnect(),
            }}
          />
        );
      }}
      {() =>
        logOpen() ? (
          <CoreLogDialog onLoad={props.onLoadCoreLog} onClose={() => logOpen.set(false)} />
        ) : null
      }
    </>
  );
}
