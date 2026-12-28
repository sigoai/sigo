import { Text, View } from "nsh";

/** The `tile-*` colors, from 1 on. Another number takes the first. */
const TONES = [
  { box: "bg-tile-1", letter: "text-fg-on-tile-1" },
  { box: "bg-tile-2", letter: "text-fg-on-tile-2" },
  { box: "bg-tile-3", letter: "text-fg-on-tile-3" },
  { box: "bg-tile-4", letter: "text-fg-on-tile-4" },
] as const;

/** The radius of a tile is 22.5% of its side, which NSH cannot take as a percentage.
 * `sm` before the name of a Workspace in the list, `md` in the Command palette. */
const SIZES = {
  sm: {
    box: "w-5 h-5 rounded-[4.5px]",
    letter: "text-(--text-caption) font-bold",
  },
  md: {
    box: "w-[22px] h-[22px] rounded-(--radius-inner)",
    letter: "text-(--text-label) font-semibold",
  },
} as const;

/** The first letter of a Workspace on its color. */
export function InitialTile(props: {
  readonly letter: string;
  readonly tone: number;
  readonly size?: keyof typeof SIZES;
}) {
  const tone = () => TONES[props.tone - 1] ?? TONES[0];
  const size = () => SIZES[props.size ?? "sm"];
  return (
    <View
      class={`shrink-0 items-center justify-center ${size().box} ${tone().box}`}
      accessibilityElementsHidden
    >
      <Text class={`${size().letter} ${tone().letter} select-none`}>{props.letter}</Text>
    </View>
  );
}
