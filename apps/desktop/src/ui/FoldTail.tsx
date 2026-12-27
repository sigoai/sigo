import { Canvas, token, View, split } from "nsh";

import { movesWhile, useWave } from "./dot-motion.ts";
import { TAIL_Y, tailColumns } from "./dot-shapes.ts";

export interface FoldTailProps {
  /** Agents inside that need the person. They give the tail its color. */
  readonly needs: number;
  /** Agents inside that work. The tail flows while there is one. */
  readonly working: number;
  /** `sm` stands before the number of the tabs out of view. */
  readonly size?: "sm" | "md";
  readonly testID?: string;
}

/** What a folded level says, or nothing: "2 need you, 1 working". */
export function foldTailLabel(needs: number, working: number): string {
  return [
    needs > 0 ? `${needs} ${needs === 1 ? "needs" : "need"} you` : "",
    working > 0 ? `${working} working` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * The halftone at the end of a folded row (`DeskShell.dc.html`, decision 0179). Its color is the
 * most urgent state inside. It flows while an agent works there, and stands still at full size
 * when someone only waits, so what needs you is never the faintest.
 */
export function FoldTail(props: FoldTailProps) {
  const [passed] = split(props, ["testID"]);
  const moving = movesWhile(() => props.working > 0);
  const wave = useWave(moving);
  const columns = () => (props.size === "sm" ? 6 : 11);
  return (
    <View
      class={`h-3.5 shrink-0 ${props.size === "sm" ? "w-[27px]" : "w-[50px]"}`}
      style={{ pointerEvents: "none" }}
      accessible={true}
      role="image"
      accessibilityLabel={foldTailLabel(props.needs, props.working)}
      {...passed}
    >
      <Canvas
        class="w-full h-full"
        draw={(cx) => {
          cx.fillStyle = token(props.needs > 0 ? "status-attention" : "status-active");
          const live = moving();
          for (const column of tailColumns(columns())) {
            const r = live ? wave(column.phase, column.r) : column.r;
            for (const y of TAIL_Y) {
              cx.beginPath();
              cx.arc(column.x, y, r, 0, Math.PI * 2);
              cx.fill();
            }
          }
        }}
      />
    </View>
  );
}
