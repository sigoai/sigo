import { Canvas, computed, token, View, split } from "nsh";

import { movesWhile, useBraille } from "./dot-motion.ts";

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

/** The 2 by 3 braille cell stays the same size on every frame. */
function WorkingDots() {
  const moving = movesWhile(() => true);
  const opacity = useBraille(moving);
  return (
    <Canvas
      class="w-2 h-3.5"
      draw={(cx) => {
        cx.fillStyle = token("status-active");
        if (!moving()) {
          cx.beginPath();
          cx.arc(4, 7, 3, 0, Math.PI * 2);
          cx.fill();
          return;
        }
        for (let dot = 0; dot < 6; dot++) {
          cx.globalAlpha = opacity(dot);
          cx.beginPath();
          cx.arc(dot < 3 ? 2 : 6, 3 + (dot % 3) * 4, 1.35, 0, Math.PI * 2);
          cx.fill();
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
