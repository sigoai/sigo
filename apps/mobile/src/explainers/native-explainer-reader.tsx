import { requireNativeView } from "expo";
import type { StyleProp, ViewStyle } from "react-native";

export const NativeExplainerReader = requireNativeView<{
  style: StyleProp<ViewStyle>;
  document: string;
  find: string;
  onUnavailable: () => void;
}>("SigoExplainerReader");
