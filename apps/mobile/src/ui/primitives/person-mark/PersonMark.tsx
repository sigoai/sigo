// A person by the first letter of their name (board MarkIcon, `who=person`).
import { Text, View } from "react-native";

export function PersonMark({ name, size = 26 }: { readonly name: string; readonly size?: number }) {
  const first = name.trim().codePointAt(0);
  return (
    <View
      accessible={false}
      testID="person-mark"
      className="items-center justify-center rounded-full bg-fill-strong"
      style={{ width: size, height: size }}
    >
      {/* A drawing, not text to read: it stays inside its circle at every text size. */}
      <Text
        allowFontScaling={false}
        className="font-semibold text-fg-muted"
        style={{ fontSize: size / 2, lineHeight: size }}
      >
        {first === undefined ? "" : String.fromCodePoint(first).toUpperCase()}
      </Text>
    </View>
  );
}
