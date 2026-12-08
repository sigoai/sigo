// DropButton -- 32pt height, fill-2 background, truncated label + down chevron.
// Without `onPress`, renders purely visually (as a menu trigger: taps belong to the menu, so no inner Pressable).
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { verticalHitSlop } from "../../foundation/hitTarget.ts";
import { capsuleShape } from "../../foundation/radius.ts";
import { Icon } from "../icon/Icon.tsx";

type DropButtonProps = {
  readonly label: string;
  /** Allows shrinking inside a flex row (truncating long labels); does not shrink by default. */
  readonly grow?: boolean;
} & (
  | {
      readonly onPress: () => void;
      readonly testID: string;
      readonly accessibilityLabel: string;
    }
  /** Purely visual trigger (wrapped inside a menu; testID / accessibilityLabel belong on the menu). */
  | {
      readonly onPress?: undefined;
      readonly testID?: undefined;
      readonly accessibilityLabel?: undefined;
    }
);

// 32pt capsule; vertical hitSlop pads the < 44pt height to a full touch target.
const DROP_HEIGHT = 32;
const DROP_SHAPE = capsuleShape(DROP_HEIGHT);
const DROP_HIT_SLOP = verticalHitSlop(DROP_HEIGHT);

export function DropButton({ label, onPress, testID, accessibilityLabel, grow }: DropButtonProps) {
  const colors = useThemeColors();
  const className = `min-w-0 flex-row items-center gap-1.5 bg-fill-regular pl-3 pr-2.5 ${grow === true ? "shrink" : ""}`;
  const content = (
    <>
      <Text numberOfLines={1} className="shrink text-body font-semibold text-fg">
        {label}
      </Text>
      <Icon name="chevron-down" size={14} color={colors.fgSubtle} />
    </>
  );
  if (onPress === undefined)
    return (
      <View style={DROP_SHAPE} className={className}>
        {content}
      </View>
    );
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={DROP_HIT_SLOP}
      style={DROP_SHAPE}
      className={className}
    >
      {content}
    </Pressable>
  );
}
