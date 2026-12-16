import { requireNativeView } from "expo";
import type { StyleProp, ViewStyle } from "react-native";

export const NativeExplainerReader = requireNativeView<{
  style: StyleProp<ViewStyle>;
  document: string;
  find: string;
  command?: string | undefined;
  onReaderEvent?: ((event: { nativeEvent: { data: string } }) => void) | undefined;
  onUnavailable: () => void;
}>("SigoExplainerReader");
