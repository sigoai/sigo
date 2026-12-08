import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
// Compact time picker: native compact `UIDatePicker` on iOS (tapping the pill opens the system wheel popover);
// Android has no compact mode, so it falls back to a pill displaying the current time that opens the system time dialog.
// Hours/minutes and 12/24-hour format follow the device locale (matching the Android dialog).
import { Platform, Pressable, Text } from "react-native";

import { useResolvedTheme } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { verticalHitSlop } from "../../foundation/hitTarget.ts";
import { capsuleShape } from "../../foundation/radius.ts";

type MinuteInterval = 1 | 2 | 3 | 4 | 5 | 6 | 10 | 12 | 15 | 20 | 30;

interface TimePickerProps {
  /** Only hour and minute are read; the date portion is returned unchanged. */
  readonly value: Date;
  readonly onChange: (value: Date) => void;
  /** Screen-reader label (the control itself only reads the time without context). */
  readonly accessibilityLabel: string;
  readonly testID?: string;
  /** Minute step interval, defaults to 1. */
  readonly minuteInterval?: MinuteInterval;
}

export function TimePicker(props: TimePickerProps) {
  return Platform.OS === "ios" ? <IosTimePicker {...props} /> : <DialogTimePicker {...props} />;
}

function IosTimePicker({
  value,
  onChange,
  accessibilityLabel,
  testID,
  minuteInterval,
}: TimePickerProps) {
  const theme = useResolvedTheme();
  const colors = useThemeColors();
  return (
    <DateTimePicker
      value={value}
      mode="time"
      display="compact"
      themeVariant={theme}
      accentColor={colors.fillPrimary}
      {...(minuteInterval === undefined ? {} : { minuteInterval })}
      accessibilityLabel={accessibilityLabel}
      {...(testID === undefined ? {} : { testID })}
      onValueChange={(_event, next) => onChange(next)}
    />
  );
}

// Android dialog trigger pill: 34pt tall, padded vertically to reach the 44pt hit target.
const DIALOG_HEIGHT = 34;
const DIALOG_SHAPE = capsuleShape(DIALOG_HEIGHT);
const DIALOG_HIT_SLOP = verticalHitSlop(DIALOG_HEIGHT);

function DialogTimePicker({
  value,
  onChange,
  accessibilityLabel,
  testID,
  minuteInterval,
}: TimePickerProps) {
  const parts = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).formatToParts(value);
  const label = parts.map((part) => part.value).join("");
  // Presence of dayPeriod (e.g., AM / PM) indicates 12-hour clock; keep the dialog consistent with the pill rather than falling back to device settings.
  const is24Hour = !parts.some((part) => part.type === "dayPeriod");
  return (
    <Pressable
      {...(testID === undefined ? {} : { testID })}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() =>
        DateTimePickerAndroid.open({
          value,
          mode: "time",
          is24Hour,
          ...(minuteInterval === undefined ? {} : { minuteInterval }),
          onValueChange: (_event, next) => onChange(next),
        })
      }
      hitSlop={DIALOG_HIT_SLOP}
      style={DIALOG_SHAPE}
      className="items-center justify-center bg-fill-regular px-3"
    >
      <Text className="text-body text-fg font-mono-semibold">{label}</Text>
    </Pressable>
  );
}
