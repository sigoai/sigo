// The Chat view's composer (IOSChat board): a glass pill floating over the conversation's bottom edge. One line sits
// in a 44pt row between the attach control and Send; once the draft needs a second line, or outgrows its slot, the
// text lifts to the pill's full width and the controls stay on a toolbar row below it, the pill easing to each new
// height. The text grows to four lines and scrolls past them. The host draws what goes behind it. Stop takes Send's place while the agent works with
// nothing to send (decision 0108). Presentation only: the thread owns the draft and decides what Send and Stop do.
import { useState, type ReactNode, type Ref } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type TextInputInstance,
  type TextInputProps,
} from "react-native";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useElevations } from "../../../platform/theme/elevation.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { hitSlopFor } from "../../foundation/hitTarget.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { motionDurations, motionWorkletEasings } from "../../foundation/motionTokens.ts";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";

/** Pill corner radius; a continuous curve would flatten the ends of a one-line pill. */
const RADIUS = 27;
/** Space between the pill's edges and the row. */
const PILL_PADDING = 2;
/** One-line row: the height of the controls on either side of the text. */
const ROW = 44;
/** The text box at one line, centered in the row. */
const EDITOR_MIN = 36;
/** Space inside the text box above the first line and below the last. */
const TEXT_INSET = 6;
/** The text box sits this far inside its slot between the controls. */
const SLOT_INSET = 4;
/** Side insets of the text once it lifts to the pill's full width. */
const EXPANDED_INSET = 14;
/** Room under the lifted text for the toolbar row. */
const TOOLBAR = 52;
/** Lines shown before the text scrolls. */
const MAX_LINES = 4;
/** Space between the window's bottom edge (or the keyboard) and the pill. */
const GUTTER = 6;
/** Least room under the pill where there is no home indicator. */
const MIN_BOTTOM = 12;
/** Send and Stop: a circle in a full-height touch target. */
const ACTION_CIRCLE = 30;

const RESIZE = {
  duration: motionDurations.composerResize,
  easing: motionWorkletEasings.composerResize,
  reduceMotion: ReduceMotion.System,
};

/**
 * Room the composer keeps under its pill at rest: the home indicator's safe area, at least `MIN_BOTTOM`. All of it
 * goes behind an open keyboard, which then sits `GUTTER` below the pill; hosts pass it as the footer's keyboard inset.
 */
export function useChatThreadComposerBottomInset() {
  return Math.max(useSafeAreaInsets().bottom, MIN_BOTTOM);
}

export interface ChatThreadComposerProps {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly selection?: TextInputProps["selection"];
  readonly onSelectionChange?: TextInputProps["onSelectionChange"];
  /** Placeholder, also the input's accessibility label. */
  readonly placeholder: string;
  readonly onSend: () => void;
  /** Shown instead of Send while given (the agent works and the draft is empty). */
  readonly onStop?: (() => void) | undefined;
  readonly stopLabel: string;
  /** Send is dimmed until the conversation can take a message; the draft stays editable. */
  readonly ready: boolean;
  /** Something Send waits for (an image upload): a spinner in Send's place. */
  readonly sending: boolean;
  readonly sendingLabel: string;
  /** The control left of the text: attach, the system paste button, or a refusal. Omitted = none. */
  readonly leading?: ReactNode;
  readonly previews?: ReactNode;
  readonly hasAttachments?: boolean;
  readonly autoFocus?: boolean | undefined;
  readonly inputRef?: Ref<TextInputInstance>;
  /** Input `${testID}-input`, pill `${testID}-pill`, Send `${testID}-send`, Stop `${testID}-stop`. */
  readonly testID: string;
}

export function ChatThreadComposer({
  value,
  onChangeText,
  selection,
  onSelectionChange,
  placeholder,
  onSend,
  onStop,
  stopLabel,
  ready,
  sending,
  sendingLabel,
  leading,
  previews,
  hasAttachments = false,
  autoFocus,
  inputRef,
  testID,
}: ChatThreadComposerProps) {
  const colors = useThemeColors();
  const elevation = useElevations().floating;
  const bottom = useChatThreadComposerBottomInset();
  const editor = useEditorGeometry(value);
  const canSend = ready && !sending && (hasAttachments || value.trim() !== "");
  return (
    <View
      testID={testID}
      className="px-[12px]"
      style={{ paddingTop: GUTTER, paddingBottom: bottom + GUTTER }}
    >
      <View style={{ borderRadius: RADIUS, ...(elevation && { boxShadow: elevation }) }}>
        <View
          testID={`${testID}-pill`}
          className={`overflow-hidden ${Platform.OS === "android" ? "border-[0.5px] border-line-glass" : ""}`}
          style={{ borderRadius: RADIUS }}
        >
          <GlassBackdrop shape={{ cornerRadius: RADIUS }} />
          {previews}
          <Animated.View testID={`${testID}-draft-layout`} style={editor.pillStyle}>
            {/* The row fills the pill, so its controls ride the bottom edge as the text lifts above them. */}
            <View
              className="flex-1 flex-row items-end"
              style={{ marginVertical: PILL_PADDING }}
              onLayout={editor.onRowLayout}
            >
              {leading ?? <View style={{ width: EXPANDED_INSET - SLOT_INSET }} />}
              <View
                className="min-w-0"
                onLayout={editor.onSlotLayout}
                style={
                  editor.expanded ? { flex: 0, width: 0, height: ROW } : { flex: 1, height: ROW }
                }
              />
              <View
                className="flex-row items-end justify-end"
                style={editor.expanded ? { flex: 1 } : undefined}
              >
                {onStop ? (
                  <ActionButton
                    testID={`${testID}-stop`}
                    label={stopLabel}
                    onPress={onStop}
                    tone="stop"
                  />
                ) : (
                  <ActionButton
                    testID={`${testID}-send`}
                    label={sending ? sendingLabel : "Send"}
                    onPress={onSend}
                    tone={sending ? "sending" : canSend ? "ready" : "disabled"}
                  />
                )}
              </View>
            </View>
            <Animated.View style={editor.editorStyle}>
              <TextInput
                ref={inputRef}
                testID={`${testID}-input`}
                accessibilityLabel={placeholder}
                placeholder={placeholder}
                placeholderTextColor={colors.fgSubtle}
                selectionColor={colors.fillPrimary}
                value={value}
                onChangeText={onChangeText}
                selection={selection}
                onSelectionChange={onSelectionChange}
                {...(autoFocus && { autoFocus })}
                multiline
                scrollEnabled={editor.scrolls}
                disableFullscreenUI
                className="flex-1 text-title font-normal text-fg"
                style={{ paddingTop: TEXT_INSET, paddingBottom: TEXT_INSET, paddingHorizontal: 0 }}
              />
            </Animated.View>
            {/* Unseen measures in the input's type: one line's height, the draft's widest line unwrapped, and the
              draft's height wrapped at the full width. (A text view that does not scroll reports its own frame as
              its content size, so the input cannot say how tall its text is.) */}
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="absolute left-0 top-0 items-start"
              style={{ width: 100_000, opacity: 0 }}
            >
              <Text className="text-title font-normal" onLayout={editor.onLineLayout}>
                A
              </Text>
              <Text className="text-title font-normal" onLayout={editor.onDraftLayout}>
                {value}
              </Text>
              <View style={{ width: editor.textWidth }}>
                <Text className="text-title font-normal" onLayout={editor.onWrappedLayout}>
                  {/* A trailing newline starts a line of its own in the input. */}
                  {value.endsWith("\n") ? `${value}\u200b` : value}
                </Text>
              </View>
            </View>
          </Animated.View>
        </View>
      </View>
    </View>
  );
}

/**
 * Where the text sits. Compact, it fills its slot between the controls, hung `SLOT_INSET` inside it; expanded, it
 * spans the pill, hung from the pill's top so it rides the rising edge, with the toolbar row under it. Only the near
 * edge moves on the way: the far edge snaps, so the line does not rewrap mid-flight.
 */
function useEditorGeometry(value: string) {
  const [line, setLine] = useState(0);
  const [draftWidth, setDraftWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const [fullWidth, setFullWidth] = useState(0);
  const [slot, setSlot] = useState({ x: 0, width: 0 });
  const rowWidth = useSharedValue(0);
  // A line that fits the full width may still overflow the slot: decide on the draft's unwrapped width, which the
  // expanded layout cannot change, so widening never collapses it again.
  const expanded =
    value !== "" &&
    (value.includes("\n") || (slot.width > 0 && draftWidth > slot.width - 2 * SLOT_INSET));
  const minimum = Math.max(EDITOR_MIN, line + 2 * TEXT_INSET);
  const height =
    line === 0
      ? minimum
      : Math.max(minimum, Math.min(line * MAX_LINES, contentHeight) + 2 * TEXT_INSET);
  const progress = useDerivedValue(() => withTiming(expanded ? 1 : 0, RESIZE));
  const editorHeight = useDerivedValue(() => withTiming(height, RESIZE));
  const slotX = slot.x;
  const slotWidth = slot.width;
  const compactTop = (ROW - EDITOR_MIN) / 2;
  const pillStyle = useAnimatedStyle(() => ({
    height: 2 * PILL_PADDING + ROW + (editorHeight.value + TOOLBAR - ROW) * progress.value,
  }));
  const editorStyle = useAnimatedStyle(() => {
    const compactLeft = slotX + SLOT_INSET;
    const compactRight = rowWidth.value - slotX - slotWidth + SLOT_INSET;
    return {
      position: "absolute",
      overflow: "hidden",
      // Until the slot's first layout the text would draw over the leading control.
      opacity: expanded || slotWidth > 0 ? 1 : 0,
      top: PILL_PADDING + compactTop * (1 - progress.value),
      height: expanded ? editorHeight.value : EDITOR_MIN,
      left: compactLeft + (EXPANDED_INSET - compactLeft) * progress.value,
      right: expanded ? EXPANDED_INSET : compactRight,
    };
  });
  return {
    expanded,
    // Rounding in the measure must not make four lines scroll.
    scrolls: line > 0 && contentHeight > line * MAX_LINES + 1,
    textWidth: Math.max(0, fullWidth - 2 * EXPANDED_INSET),
    pillStyle,
    editorStyle,
    onRowLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      rowWidth.set(nativeEvent.layout.width);
      setFullWidth(nativeEvent.layout.width);
    },
    onSlotLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      // Expanded, the slot gives its width to the toolbar; keep the compact geometry for the way back.
      if (!expanded) setSlot({ x: nativeEvent.layout.x, width: nativeEvent.layout.width });
    },
    onLineLayout: ({ nativeEvent }: LayoutChangeEvent) => setLine(nativeEvent.layout.height),
    onDraftLayout: ({ nativeEvent }: LayoutChangeEvent) => setDraftWidth(nativeEvent.layout.width),
    onWrappedLayout: ({ nativeEvent }: LayoutChangeEvent) =>
      setContentHeight(nativeEvent.layout.height),
  };
}

type ActionTone = "ready" | "disabled" | "sending" | "stop";

/** Send or Stop: a 30pt circle centered in a 44pt touch target at the row's end. */
function ActionButton({
  testID,
  label,
  onPress,
  tone,
}: {
  readonly testID: string;
  readonly label: string;
  readonly onPress: () => void;
  readonly tone: ActionTone;
}) {
  const colors = useThemeColors();
  const disabled = tone === "disabled" || tone === "sending";
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled ? { disabled: true } : undefined}
      disabled={disabled}
      onPress={onPress}
      hitSlop={hitSlopFor(ROW)}
      className="items-center justify-center active:opacity-70"
      style={{ width: ROW, height: ROW }}
    >
      <View
        className={`items-center justify-center rounded-full ${
          tone === "ready" || tone === "sending"
            ? "bg-fill-primary"
            : tone === "stop"
              ? "bg-fill-regular"
              : "bg-fill-strong"
        }`}
        style={{ width: ACTION_CIRCLE, height: ACTION_CIRCLE }}
      >
        {tone === "sending" ? (
          <ActivityIndicator size="small" color={colors.fgOnPrimary} />
        ) : tone === "stop" ? (
          <Icon name="stop" size={13} color={colors.danger} />
        ) : (
          <Icon
            name="arrow-up"
            size={16}
            color={tone === "ready" ? colors.fgOnPrimary : colors.fgDisabled}
          />
        )}
      </View>
    </Pressable>
  );
}

/** The leading control's shape: a bare 44pt icon button at the row's start (attach by default). */
export function ChatThreadComposerAttach({
  testID,
  label,
  icon = "add",
  onPress,
  refused = false,
}: {
  readonly testID: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly onPress: () => void;
  /** The agent takes no images: greyed out, and tapping explains why (decision 0107). */
  readonly refused?: boolean;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(refused && { accessibilityState: { disabled: true } })}
      onPress={onPress}
      className="items-center justify-center active:opacity-70"
      style={{ width: ROW, height: ROW }}
    >
      <Icon name={icon} size={20} color={refused ? colors.fgDisabled : colors.fg} />
    </Pressable>
  );
}
