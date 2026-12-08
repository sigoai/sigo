// List empty state: icon badge + optional title + description + optional action.
// Sigo does not import Berth's IconHero or SwiftUI ContentUnavailableView; both platforms share one JS layout.
import { Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";

export interface EmptyStateAction {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string | undefined;
}

interface EmptyStateProps {
  icon: IconName;
  title?: string;
  text: string;
  action?: EmptyStateAction;
  testID?: string;
}

export function EmptyState({ icon, title, text, action, testID }: EmptyStateProps) {
  const colors = useThemeColors();
  return (
    <View testID={testID} className="items-center px-5 py-16">
      <View className="h-14 w-14 items-center justify-center rounded-full bg-fill-regular">
        <Icon name={icon} size={26} color={colors.fgSubtle} />
      </View>
      {title !== undefined && (
        <Text
          accessibilityRole="header"
          className="mt-3 text-center text-title-lg font-bold text-fg"
        >
          {title}
        </Text>
      )}
      <Text
        className={`${title === undefined ? "mt-3" : "mt-2"} text-center text-body leading-5 text-fg-muted`}
      >
        {text}
      </Text>
      {action !== undefined && (
        <View className="mt-4">
          <Button variant="primary" size="regular" testID={action.testID} onPress={action.onPress}>
            {action.label}
          </Button>
        </View>
      )}
    </View>
  );
}
