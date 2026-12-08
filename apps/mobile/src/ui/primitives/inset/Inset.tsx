// Horizontal inset container: standardizes left/right padding (16px, `px-gutter`) for lists and sections.
import type { ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

interface InsetProps {
  readonly children: ReactNode;
  /** Layout classes only (gap / flex / margin); horizontal padding belongs to this primitive. */
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}

export function Inset({ children, className, style }: InsetProps) {
  return (
    <View className={`px-gutter ${className ?? ""}`} style={style}>
      {children}
    </View>
  );
}
