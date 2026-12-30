// The mark of a Space (board SpaceMark): 3 by 3 dots of one color that grow towards one corner. Same geometry as
// apps/desktop/src/ui/dot-shapes.ts. Picking a color or shape is a Desktop action and stays on that Mac, so here every
// Space has the mark of its turn.
import Svg, { Path } from "react-native-svg";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

const CELL = 20 / 3;
const STEPS = [-1, 0, 1] as const;

function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
}

/** Towards the bottom left, bottom right, top right and top left. */
const SHAPES = [
  (x: number, y: number) => 1 - (x + 1 + 1 - y) / 4,
  (x: number, y: number) => 1 - (1 - x + 1 - y) / 4,
  (x: number, y: number) => 1 - (1 - x + y + 1) / 4,
  (x: number, y: number) => 1 - (x + 1 + y + 1) / 4,
].map((grow) =>
  STEPS.flatMap((x) =>
    STEPS.map((y) => circle(12 + CELL * x, 12 + CELL * y, CELL * (0.17 + 0.32 * grow(x, y)))),
  ).join(""),
);
const COLORS = ["labelBlue", "labelViolet", "labelTeal"] as const;

export function SpaceMark({
  index,
  quiet = false,
  size = 13,
}: {
  /** The place of the Space on its computer. */
  readonly index: number;
  /** Its computer cannot be reached. */
  readonly quiet?: boolean;
  readonly size?: number;
}) {
  const colors = useThemeColors();
  const color = colors[COLORS[index % COLORS.length] ?? COLORS[0]];
  return (
    <Svg accessible={false} width={size} height={size} viewBox="0 0 24 24">
      <Path d={SHAPES[index % SHAPES.length] ?? ""} fill={quiet ? colors.fgSubtle : color} />
    </Svg>
  );
}
