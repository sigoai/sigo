import { View } from "react-native";

const HEIGHTS = [
  6, 10, 16, 9, 22, 14, 26, 18, 8, 12, 24, 20, 10, 16, 28, 14, 8, 18, 22, 12, 6, 14, 20, 10, 6,
] as const;

/** Says that the microphone is open. A fixed drawing: it does not follow the voice. */
export function Wave({ tone }: { readonly tone: string }) {
  return (
    <View accessible={false} className="h-7 flex-row items-center gap-[3px]">
      {HEIGHTS.map((height, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- a fixed drawing
        <View key={index} style={{ height }} className={`w-[3px] rounded-full ${tone}`} />
      ))}
    </View>
  );
}
