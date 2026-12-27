import { Text, View } from "react-native";

/** Why nothing on the card can be changed now. */
export function CardOffline({ text }: { readonly text: string }) {
  return (
    <View accessibilityRole="alert" className="rounded-2xl mt-3.5 bg-fill-regular px-4 py-3.5">
      <Text className="text-title font-semibold text-fg">Computer offline</Text>
      <Text className="mt-0.5 text-body text-fg-muted">{text}</Text>
    </View>
  );
}
