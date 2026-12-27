import { Canvas, computed, token, View, split } from "nsh";

import { type LightStep, movesWhile, useLight } from "./dot-motion.ts";

/** What an agent does. An error is its word in `danger`, not a mark. */
export type AgentMarkState = "needs" | "working" | "done" | "idle";

export const AGENT_STATE_WORDS: Readonly<Record<AgentMarkState, string>> = {
  needs: "Needs you",
  working: "Working",
  done: "Done",
  idle: "Idle",
};

/** The state the core reports, as the mark that stands for it. */
export function agentMarkState(state: string | null | undefined): AgentMarkState | null {
  switch (state) {
    case "Needs you":
    case "Error":
      return "needs";
    case "In progress":
      return "working";
    case "Done":
      return "done";
    case "Idle":
      return "idle";
    default:
      return null;
  }
}

export interface StateMarkProps {
  readonly state: AgentMarkState;
  /** The state is written beside it, so screen readers skip the mark. */
  readonly labelled?: boolean;
  readonly class?: string;
  readonly testID?: string;
}

const WORKING_X = [1.7, 6.3] as const;
const WORKING_ROWS: readonly { step: LightStep; y: number; still: readonly [number, number] }[] = [
  { step: 0, y: 2.4, still: [1, 1] },
  { step: 1, y: 7, still: [0.68, 0.7] },
  { step: 2, y: 11.6, still: [0.42, 0.4] },
];
const DOT_RADIUS = 1.8;

/** Six dots, 2 wide and 3 high. The light goes up and down through the rows. */
function WorkingDots() {
  const moving = movesWhile(() => true);
  const light = useLight(moving);
  return (
    <Canvas
      class="w-2 h-3.5"
      draw={(cx) => {
        cx.fillStyle = token("status-active");
        const live = moving();
        for (const { step, y, still } of WORKING_ROWS) {
          const r = live
            ? light(step, 0.42 * DOT_RADIUS, 0.68 * DOT_RADIUS, DOT_RADIUS)
            : still[0] * DOT_RADIUS;
          cx.globalAlpha = live ? light(step, 0.4, 0.7, 1) : still[1];
          for (const x of WORKING_X) {
            cx.beginPath();
            cx.arc(x, y, r, 0, Math.PI * 2);
            cx.fill();
          }
        }
      }}
    />
  );
}

/**
 * What an agent does, drawn the same everywhere (`StateMark.dc.html`, decision 0179): a red dot, a
 * green dot, a gray ring, and moving dots while it works. Only work moves.
 */
export function StateMark(props: StateMarkProps) {
  const [passed] = split(props, ["testID"]);
  const state = computed(() => props.state);
  return (
    <View
      class={`w-2 h-3.5 shrink-0 items-center justify-center ${props.class ?? ""}`}
      style={{ pointerEvents: "none" }}
      {...passed}
      accessible={!props.labelled}
      accessibilityElementsHidden={Boolean(props.labelled)}
      role="image"
      accessibilityLabel={AGENT_STATE_WORDS[state()]}
    >
      {() => {
        switch (state()) {
          case "working":
            return <WorkingDots />;
          case "needs":
            return <View class="w-[7px] h-[7px] rounded-(--radius-capsule) bg-status-attention" />;
          case "done":
            return <View class="w-[7px] h-[7px] rounded-(--radius-capsule) bg-status-done" />;
          default:
            return (
              <View class="w-[7px] h-[7px] rounded-(--radius-capsule) border-[1.5px] border-status-idle" />
            );
        }
      }}
    </View>
  );
}
