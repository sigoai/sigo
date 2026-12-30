// Gallery: stateful demos for interactive primitives (toggles, tabs, sort, time picker, inputs).
import { useState } from "react";
import { View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import {
  Icon,
  Input,
  LineTabs,
  PillTabs,
  Segmented,
  Slider,
  SortControl,
  TimePicker,
  Toggle,
  type SortDirection,
} from "../../../ui/index.ts";
import { FILTER_OPTIONS, noop, type FilterValue } from "../fixtures.ts";

export const BUTTON_VARIANTS = [
  "accent",
  "primary",
  "secondary",
  "outline",
  "ghost",
  "link",
  "destructive",
] as const;

export function ToggleDemo({ initial, disabled }: { initial: boolean; disabled?: boolean }) {
  const [on, setOn] = useState(initial);
  return (
    <Toggle
      on={on}
      onChange={setOn}
      accessibilityLabel="Notifications"
      {...(disabled === true && { disabled })}
    />
  );
}

export function SegmentedDemo({ small }: { small: boolean }) {
  const [value, setValue] = useState<FilterValue>("all");
  return <Segmented options={FILTER_OPTIONS} value={value} onChange={setValue} small={small} />;
}

export function SliderDemo() {
  const [value, setValue] = useState(13);
  return (
    <Slider value={value} min={10} max={20} onChange={setValue} accessibilityLabel="Text size" />
  );
}

const SEGMENTED_ICON_OPTIONS = [
  { value: "terminal", label: "Terminal", icon: "terminal-outline" },
  { value: "chat", label: "Chat", icon: "chatbubble-outline" },
] as const;

export function SegmentedIconsDemo() {
  const [value, setValue] = useState<"terminal" | "chat">("chat");
  return (
    <Segmented
      options={SEGMENTED_ICON_OPTIONS}
      value={value}
      onChange={setValue}
      accessibilityLabel="View"
    />
  );
}

export function LineTabsDemo({ size }: { size: "sm" | "md" | "lg" }) {
  const [value, setValue] = useState<FilterValue>("attention");
  return <LineTabs options={FILTER_OPTIONS} value={value} onChange={setValue} size={size} />;
}

export function PillTabsDemo({ variant }: { variant: "fill" | "solid" }) {
  const [value, setValue] = useState<FilterValue>("active");
  return <PillTabs options={FILTER_OPTIONS} value={value} onChange={setValue} variant={variant} />;
}

export function SortControlDemo() {
  const [direction, setDirection] = useState<SortDirection>("desc");
  return (
    <SortControl
      label="Recent activity"
      direction={direction}
      onPressLabel={noop}
      onToggleDirection={() => setDirection((current) => (current === "asc" ? "desc" : "asc"))}
      testID="gallery-sort-control"
    />
  );
}

export function TimePickerDemo() {
  const [value, setValue] = useState(() => new Date(2026, 10, 27, 22, 30));
  return (
    <TimePicker
      value={value}
      onChange={setValue}
      accessibilityLabel="Reminder time"
      minuteInterval={5}
    />
  );
}

export function InputDemo({ initial, editable }: { initial: string; editable: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <Input
      accessibilityLabel="Computer name"
      placeholder="Name this computer"
      value={value}
      onChangeText={setValue}
      editable={editable}
    />
  );
}

export function IconDemo() {
  const colors = useThemeColors();
  return (
    <View className="flex-row gap-3">
      <Icon name="terminal-outline" size={22} color={colors.fg} />
      <Icon name="checkmark-circle" size={22} color={colors.statusDone} />
      <Icon name="alert-circle" size={22} color={colors.statusAttention} />
      <Icon name="close-circle-outline" size={22} color={colors.danger} />
    </View>
  );
}
