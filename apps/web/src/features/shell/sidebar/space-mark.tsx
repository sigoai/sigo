import { cn } from "../../../ui/index.ts";

// The mark of a Space: 3 by 3 dots (DeskShell board, decisions 0179 and 0181). Same geometry as
// apps/desktop/src/ui/dot-shapes.ts. Picking a color or shape is a Desktop action, so here every
// Space has the mark of its turn.

const CELL = 20 / 3;
const STEPS = [-1, 0, 1] as const;

const SHAPES = [
  (x: number, y: number) => 1 - (x + 1 + 1 - y) / 4,
  (x: number, y: number) => 1 - (1 - x + 1 - y) / 4,
  (x: number, y: number) => 1 - (1 - x + y + 1) / 4,
  (x: number, y: number) => 1 - (x + 1 + y + 1) / 4,
] as const;
const COLORS = ["text-label-blue", "text-label-violet", "text-label-teal"] as const;

/** `index` is the place of the Space on its computer. */
export function SpaceMark({ index }: { index: number }) {
  const size = SHAPES[index % SHAPES.length] ?? SHAPES[0];
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn("size-4.25 flex-none", COLORS[index % COLORS.length])}
    >
      {STEPS.flatMap((x) =>
        STEPS.map((y) => (
          <circle
            key={`${x}:${y}`}
            cx={12 + CELL * x}
            cy={12 + CELL * y}
            r={CELL * (0.17 + 0.32 * size(x, y))}
          />
        )),
      )}
    </svg>
  );
}
