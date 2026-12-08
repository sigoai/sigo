// Underline tabs: text triggers + tracking indicator; supports horizontal scrolling and auto-scroll to selected item.
// Sigo palette: active = neutral `primary`, inactive = `fg-subtle`.
import { useRef, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
} from "react-native";
import Animated, { type SharedValue } from "react-native-reanimated";

import { useLineTabsIndicator } from "./useLineTabsIndicator.ts";

type LineTabOption<Value extends string> = Value | { value: Value; label: string };

/** Size presets swap font size, weight, and spacing together to prevent invalid boolean combinations. */
export type LineTabSize = "sm" | "md" | "kit" | "lg";

const SIZE_TEXT: Record<LineTabSize, { active: string; idle: string }> = {
  sm: {
    active: "text-label font-extrabold text-fill-primary",
    idle: "text-label font-semibold text-fg-subtle",
  },
  md: {
    active: "text-body font-bold text-fill-primary",
    idle: "text-body font-medium text-fg-subtle",
  },
  kit: {
    active: "text-body font-semibold text-fill-primary",
    idle: "text-body font-semibold text-fg-muted",
  },
  lg: {
    active: "text-title font-extrabold text-fill-primary",
    idle: "text-title font-semibold text-fg-subtle",
  },
};

const SIZE_GAP: Record<LineTabSize, string> = {
  sm: "gap-5",
  md: "gap-[22px]",
  kit: "gap-5",
  lg: "gap-6",
};

const SIZE_PAD: Record<LineTabSize, string> = {
  sm: "pb-2.5",
  md: "pb-[11px]",
  kit: "pb-2.5",
  lg: "pb-2.5",
};

interface LineTabsProps<Value extends string> {
  options: readonly LineTabOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  size?: LineTabSize | undefined;
  scrollable?: boolean | undefined;
  showBorder?: boolean | undefined;
  testID?: string | undefined;
  right?: ReactNode;
  /** Adds 16pt horizontal screen gutter while keeping the bottom border full-width. */
  gutter?: boolean | undefined;
  /** Fractional tab position (`page + offset`); when provided, the pager drives the indicator offset. */
  position?: SharedValue<number> | undefined;
}

const TRIGGER_HIT_SLOP = { top: 10 } as const;
const GUTTER = 16;
const GUTTER_STYLE = { paddingHorizontal: GUTTER } as const;

function optionValue<Value extends string>(option: LineTabOption<Value>) {
  return typeof option === "string" ? option : option.value;
}

function optionLabel<Value extends string>(option: LineTabOption<Value>) {
  return typeof option === "string" ? option : option.label;
}

function LineTabTriggers<Value extends string>({
  options,
  value,
  onChange,
  size = "md",
  testID,
  onTriggerLayout,
}: LineTabsProps<Value> & {
  onTriggerLayout: (optionKey: string, event: LayoutChangeEvent) => void;
}) {
  return options.map((option) => {
    const optionKey = optionValue(option);
    const isSelected = optionKey === value;
    return (
      <Pressable
        key={optionKey}
        accessibilityRole="tab"
        accessibilityState={{ selected: isSelected }}
        testID={testID === undefined ? undefined : `${testID}-${optionKey}`}
        hitSlop={TRIGGER_HIT_SLOP}
        onPress={() => onChange(optionKey)}
        onLayout={(event) => onTriggerLayout(optionKey, event)}
        className={`items-start ${SIZE_PAD[size]}`}
      >
        <Text
          testID={
            testID === undefined
              ? undefined
              : isSelected
                ? `${testID}-checked-${optionKey}`
                : `${testID}-label-${optionKey}`
          }
          className={isSelected ? SIZE_TEXT[size].active : SIZE_TEXT[size].idle}
        >
          {optionLabel(option)}
        </Text>
      </Pressable>
    );
  });
}

export function LineTabs<Value extends string>(props: LineTabsProps<Value>) {
  const {
    options,
    scrollable = false,
    showBorder = true,
    right,
    size = "md",
    value,
    testID,
    position,
    gutter = false,
  } = props;
  const gap = SIZE_GAP[size];
  const scrollRef = useRef<ScrollViewInstance>(null);
  const { indicatorStyle, onScroll, onTriggerLayout, onViewportLayout } = useLineTabsIndicator(
    options.map(optionValue),
    value,
    scrollable,
    scrollRef,
    position,
    scrollable && gutter ? GUTTER : 0,
  );
  const indicatorNode = (
    <Animated.View
      testID={testID === undefined ? undefined : `${testID}-indicator-${value}`}
      className={`absolute ${showBorder ? "-bottom-px" : "bottom-0"} left-0 h-[2px] bg-fill-primary ${size === "kit" ? "" : "rounded-full"}`}
      style={indicatorStyle}
    />
  );

  return (
    <View
      accessibilityRole="tablist"
      className={
        showBorder ? "flex-row items-center border-b border-line-hair" : "flex-row items-center"
      }
      style={gutter && !scrollable ? GUTTER_STYLE : undefined}
    >
      {scrollable ? (
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={onScroll}
          onLayout={onViewportLayout}
          className="flex-1"
          contentContainerStyle={gutter ? GUTTER_STYLE : undefined}
        >
          <View className={`flex-row ${gap}`}>
            <LineTabTriggers {...props} onTriggerLayout={onTriggerLayout} />
            {indicatorNode}
          </View>
        </ScrollView>
      ) : (
        <View className={`flex-1 flex-row ${gap}`}>
          <LineTabTriggers {...props} onTriggerLayout={onTriggerLayout} />
          {indicatorNode}
        </View>
      )}
      {right}
    </View>
  );
}
