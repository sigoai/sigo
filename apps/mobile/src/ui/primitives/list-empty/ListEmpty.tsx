// Centered list empty state (no results / category placeholder). Page-level empty states are composed with IconHero + whitespace.
import { Text, View } from "react-native";

interface ListEmptyProps {
  readonly text: string;
  /** Default `list-empty`; provide distinct prefixes when a screen has multiple empty states. */
  readonly testID?: string;
}

export function ListEmpty({ text, testID = "list-empty" }: ListEmptyProps) {
  return (
    <View testID={testID} className="flex-1 items-center justify-center px-5 py-16">
      <Text className="text-center text-label font-normal text-fg-muted">{text}</Text>
    </View>
  );
}
