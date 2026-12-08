// Screen bottom action bar: hairline top border + home indicator safe area + child layout.
// Adds home indicator inset on screens; inside a native sheet, safe area is managed natively so only breathing room is added.
import { Children, isValidElement, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useSheetScope } from "../../infra/sheet/sheetScope.ts";

type BottomActionBarVariant = "split" | "stack";

const VARIANT_STYLE: Record<BottomActionBarVariant, string> = {
  split: "flex-row",
  stack: "",
};

const BOTTOM_BREATHING = 12;

interface BottomActionBarProps {
  readonly variant?: BottomActionBarVariant;
  readonly children: ReactNode;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  readonly className?: string;
  readonly testID?: string;
}

export function BottomActionBar({
  variant = "split",
  children,
  onLayout,
  className,
  testID,
}: BottomActionBarProps) {
  const insets = useSafeAreaInsets();
  const inSheet = useSheetScope() !== null;
  const paddingBottom = inSheet ? BOTTOM_BREATHING : insets.bottom + BOTTOM_BREATHING;
  return (
    <View
      testID={testID}
      className={`gap-2.5 border-t border-line-hair bg-surface-canvas px-4 pt-3 ${VARIANT_STYLE[variant]} ${className ?? ""}`}
      style={{ paddingBottom }}
      onLayout={onLayout}
    >
      {variant === "split"
        ? Children.toArray(children).map((child, index) => (
            <View key={isValidElement(child) ? child.key : index} className="flex-1">
              {child}
            </View>
          ))
        : children}
    </View>
  );
}
