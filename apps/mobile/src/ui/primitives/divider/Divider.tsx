// Divider: 1px hairline separator, purely decorative and hidden from screen readers.
import { View } from "react-native";

type DividerOrientation = "horizontal" | "vertical";

const ORIENTATION_STYLE: Record<DividerOrientation, string> = {
  horizontal: "h-px",
  vertical: "w-px self-stretch",
};

interface DividerProps {
  readonly orientation?: DividerOrientation;
  /** Accepts layout classes only (margins / vertical height / positioning). */
  readonly className?: string;
  readonly testID?: string;
}

export function Divider({ orientation = "horizontal", className, testID }: DividerProps) {
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={`${ORIENTATION_STYLE[orientation]} bg-line-hair ${className ?? ""}`}
    />
  );
}
