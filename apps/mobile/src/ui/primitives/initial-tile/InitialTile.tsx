// Space initial tile: four colors (green / teal / pink / amber) from tile-1..4 slots.
// iOS board uses a 36pt square with radius 10; Android board uses a 40dp circle; shape follows platform, colors use tokens only.
import type { InitialTileTone } from "@sigo/design-tokens";
import { Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";

const TONE_CLASS = {
  1: { bg: "bg-tile-1", text: "text-fg-on-tile-1" },
  2: { bg: "bg-tile-2", text: "text-fg-on-tile-2" },
  3: { bg: "bg-tile-3", text: "text-fg-on-tile-3" },
  4: { bg: "bg-tile-4", text: "text-fg-on-tile-4" },
} as const satisfies Record<InitialTileTone, { readonly bg: string; readonly text: string }>;

const SHAPE = {
  ios: { box: "h-[36px] w-[36px] rounded-lg", weight: "font-semibold" },
  android: { box: "h-[40px] w-[40px] rounded-full", weight: "font-medium" },
} as const;

export function InitialTile({ letter, tone }: { letter: string; tone: InitialTileTone }) {
  const shape = SHAPE[useMobilePlatform()];
  return (
    <View
      accessible={false}
      className={`items-center justify-center ${shape.box} ${TONE_CLASS[tone].bg}`}
    >
      <Text className={`text-title ${shape.weight} ${TONE_CLASS[tone].text}`}>{letter}</Text>
    </View>
  );
}
