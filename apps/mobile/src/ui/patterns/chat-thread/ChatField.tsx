// Chat's message field, the lower part of its bottom card (IOSChat board). One line sits between the attach control
// and Send; once the draft needs a second line, or outgrows its slot, the text lifts to the card's full width and the
// controls stay on a row below it, the card easing to each new height. The text grows to four lines and scrolls past
// them. Stop takes Send's place while the agent works with nothing to send (decision 0108). Presentation only: the
// thread owns the draft and decides what Send and Stop do.
import { useState, type ReactNode, type Ref } from "react";
import {
  ActivityIndicator,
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

import { textSelectionColors } from "../../../platform/theme/palette.ts";
import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations, motionWorkletEasings } from "../../foundation/motionTokens.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { ActionMenu } from "../action-menu/ActionMenu.tsx";
import { useChatLook } from "./useChatLook.ts";

/** One line's height until it is measured. */
const LINE = 22;
/** Space inside the text box above the first line and below the last. */
const TEXT_INSET = 7;
/** The text box sits this far inside its slot between the controls. */
const SLOT_INSET = 4;
/** Side insets of the text once it lifts to the card's full width, and of a line without a control before it. */
const EXPANDED_INSET = 18;
/** Room above the lifted text, besides its own inset. */
const EXPANDED_TOP = 4;
/** Lines shown before the text scrolls. */
const MAX_LINES = 4;

const RESIZE = {
  duration: motionDurations.composerResize,
  easing: motionWorkletEasings.composerResize,
  reduceMotion: ReduceMotion.System,
};

export interface ChatFieldProps {
  readonly inputRef?: Ref<TextInputInstance> | undefined;
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly selection?: TextInputProps["selection"];
  readonly onSelectionChange?: TextInputProps["onSelectionChange"];
  readonly onFocusChange?: ((focused: boolean) => void) | undefined;
  /** It comes on the screen to be written in at once. */
  readonly autoFocus?: boolean | undefined;
  /** Placeholder, also the input's accessibility label. */
  readonly placeholder: string;
  /** Shown in place of the placeholder, which stays the label. */
  readonly example?: string | undefined;
  readonly onSend: () => void;
  /** Ticked answers that leave with Send, which says how many (rule A19). */
  readonly ticked?: number | undefined;
  /** Shown instead of Send while given (the agent works and there is nothing to send). */
  readonly onStop?: (() => void) | undefined;
  /** There is something to send, and it can go. The draft stays editable without it. */
  readonly canSend: boolean;
  /** Something Send waits for: a spinner in its place, with this label. */
  readonly waiting?: string | undefined;
  /** What is typed is a secret: dots, one line, and nothing keeps it. */
  readonly secret?: boolean | undefined;
  /**
   * Stands where Send is while nothing is written, such as the microphone (`ChatFieldMic`). Leave it out while a
   * picture waits to go.
   */
  readonly whenEmpty?: ReactNode;
  /** The control left of the text. */
  readonly leading?: ReactNode;
  /** The control left of Send. */
  readonly beforeSend?: ReactNode;
  /** There is nothing to send, and `beforeSend` has the place of Send. */
  readonly hidesSend?: boolean | undefined;
  /** What is written is on its way, and cannot be changed. */
  readonly locked?: boolean | undefined;
  /** The pictures that go with the message, above it. */
  readonly pictures?: ReactNode;
}

export function ChatField({
  inputRef,
  value,
  onChangeText,
  selection,
  onSelectionChange,
  onFocusChange,
  autoFocus = false,
  placeholder,
  example,
  onSend,
  ticked = 0,
  onStop,
  canSend,
  waiting,
  secret = false,
  whenEmpty,
  leading,
  beforeSend,
  hidesSend = false,
  locked = false,
  pictures,
}: ChatFieldProps) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const { field: row, fieldInset } = useChatLook();
  // The measures below draw the draft: a secret stays out of them, on its one line.
  const measured = secret ? "" : value;
  const editor = useEditorGeometry(measured, row);
  const empty = value === "" && !canSend && ticked === 0 && waiting === undefined;
  return (
    <View testID="chat-field" style={{ paddingHorizontal: fieldInset }}>
      {pictures}
      <Animated.View testID="chat-field-draft-layout" style={editor.boxStyle}>
        {/* The row fills the box, so its controls ride the bottom edge as the text lifts above them. */}
        <View className="flex-1 flex-row items-end" onLayout={editor.onRowLayout}>
          {leading ?? <View style={{ width: EXPANDED_INSET - SLOT_INSET }} />}
          <View
            className="min-w-0"
            onLayout={editor.onSlotLayout}
            style={editor.expanded ? { flex: 0, width: 0, height: row } : { flex: 1, height: row }}
          />
          <View
            className="flex-row items-end justify-end"
            style={editor.expanded ? { flex: 1 } : undefined}
          >
            {beforeSend}
            {onStop ? (
              <StopButton onPress={onStop} />
            ) : empty && whenEmpty ? (
              whenEmpty
            ) : (
              !hidesSend && (
                <SendButton ticked={ticked} canSend={canSend} waiting={waiting} onPress={onSend} />
              )
            )}
          </View>
        </View>
        <Animated.View style={editor.editorStyle}>
          <TextInput
            // The system draws dots on a single line only, which is another native input.
            key={secret ? "secret" : "text"}
            ref={inputRef}
            testID="chat-field-input"
            accessibilityLabel={placeholder}
            placeholder={example || placeholder}
            placeholderTextColor={colors.fgMuted}
            {...textSelectionColors(colors, platform)}
            value={value}
            editable={!locked}
            onChangeText={onChangeText}
            autoFocus={autoFocus}
            onFocus={() => onFocusChange?.(true)}
            onBlur={() => onFocusChange?.(false)}
            {...(secret
              ? {
                  secureTextEntry: true,
                  autoCapitalize: "none",
                  autoCorrect: false,
                  autoComplete: "off",
                  textContentType: "none",
                  onSubmitEditing: onSend,
                }
              : { multiline: true, scrollEnabled: editor.scrolls, selection, onSelectionChange })}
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
            {measured}
          </Text>
          <View style={{ width: editor.textWidth }}>
            <Text className="text-title font-normal" onLayout={editor.onWrappedLayout}>
              {/* A trailing newline starts a line of its own in the input. */}
              {measured.endsWith("\n") ? `${measured}\u200b` : measured}
            </Text>
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

/**
 * Where the text sits. Compact, it fills its slot between the controls, hung `SLOT_INSET` inside it; expanded, it
 * spans the card, hung from its top so it rides the rising edge, with the row of controls under it. Only the near
 * edge moves on the way: the far edge snaps, so the line does not rewrap mid-flight.
 */
function useEditorGeometry(value: string, controls: number) {
  const [line, setLine] = useState(LINE);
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
  const compactHeight = line + 2 * TEXT_INSET;
  // At the largest text sizes a line is higher than the controls.
  const row = Math.max(controls, compactHeight);
  const height = Math.max(
    compactHeight,
    Math.min(line * MAX_LINES, contentHeight) + 2 * TEXT_INSET,
  );
  const progress = useDerivedValue(() => withTiming(expanded ? 1 : 0, RESIZE));
  const editorHeight = useDerivedValue(() => withTiming(height, RESIZE));
  const slotX = slot.x;
  const slotWidth = slot.width;
  const compactTop = (row - compactHeight) / 2;
  const boxStyle = useAnimatedStyle(() => ({
    height: row + (EXPANDED_TOP + editorHeight.value) * progress.value,
  }));
  const editorStyle = useAnimatedStyle(() => {
    const compactLeft = slotX + SLOT_INSET;
    const compactRight = rowWidth.value - slotX - slotWidth + SLOT_INSET;
    return {
      position: "absolute",
      overflow: "hidden",
      // Until the slot's first layout the text would draw over the leading control.
      opacity: expanded || slotWidth > 0 ? 1 : 0,
      top: compactTop + (EXPANDED_TOP - compactTop) * progress.value,
      height: expanded ? editorHeight.value : compactHeight,
      left: compactLeft + (EXPANDED_INSET - compactLeft) * progress.value,
      right: expanded ? EXPANDED_INSET : compactRight,
    };
  });
  return {
    expanded,
    // Rounding in the measure must not make four lines scroll.
    scrolls: contentHeight > line * MAX_LINES + 1,
    textWidth: Math.max(0, fullWidth - 2 * EXPANDED_INSET),
    boxStyle,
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

/** Send: a circle in a full-height target, or, with ticked answers, how many leave with it. */
function SendButton({
  ticked,
  canSend,
  waiting,
  onPress,
}: {
  readonly ticked: number;
  readonly canSend: boolean;
  readonly waiting: string | undefined;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const { field: row, circle, strong } = useChatLook();
  const disabled = !canSend || waiting !== undefined;
  const label = ticked === 0 ? "Send" : ticked === 1 ? "Send 1 answer" : `Send ${ticked} answers`;
  return (
    <Pressable
      testID="chat-field-send"
      accessibilityRole="button"
      accessibilityLabel={waiting ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="items-center justify-center active:opacity-70"
      style={{
        minWidth: row,
        height: row,
        ...(ticked > 0 && { paddingRight: (row - circle) / 2 }),
      }}
    >
      <View
        className={`flex-row items-center justify-center gap-[6px] rounded-full ${disabled && waiting === undefined ? "bg-fill-regular" : "bg-fill-primary"} ${ticked > 0 ? "pl-[15px] pr-[11px]" : ""}`}
        style={{ minWidth: circle, height: circle }}
      >
        {waiting !== undefined ? (
          <ActivityIndicator size="small" color={colors.fgOnPrimary} />
        ) : (
          <>
            {ticked > 0 && (
              <Text className={`text-body text-fg-on-primary ${strong}`}>{`Send ${ticked}`}</Text>
            )}
            <Icon
              name="arrow-up"
              size={17}
              color={disabled ? colors.fgSubtle : colors.fgOnPrimary}
            />
          </>
        )}
      </View>
    </Pressable>
  );
}

function StopButton({ onPress }: { readonly onPress: () => void }) {
  const { field: row, circle } = useChatLook();
  return (
    <Pressable
      testID="chat-field-stop"
      accessibilityRole="button"
      accessibilityLabel="Stop"
      onPress={onPress}
      className="items-center justify-center active:opacity-70"
      style={{ width: row, height: row }}
    >
      <View
        className="items-center justify-center rounded-full bg-fill-regular"
        style={{ width: circle, height: circle }}
      >
        <View className="h-[12px] w-[12px] rounded-[3px] bg-fg" />
      </View>
    </Pressable>
  );
}

/** Where a picture or file for the next message comes from. */
export type AttachWay = "library" | "camera" | "paste" | "file";

const ATTACH_WAYS = [
  { key: "library", label: "Photo library", systemImage: "photo" },
  { key: "camera", label: "Take a photo", systemImage: "camera" },
  { key: "paste", label: "Paste picture", systemImage: "doc.on.clipboard" },
] as const;
const ATTACH_FILE = { key: "file", label: "Choose a file", systemImage: "doc" } as const;

/** The plus before the text. On iOS its menu opens where it stands (IOSChat `attach`); Android asks in a sheet. */
export function ChatFieldAttach({
  files = false,
  onAdd,
}: {
  /** The message takes any file, not only pictures. */
  readonly files?: boolean;
  /** Without a way, the page asks for one. */
  readonly onAdd: (way?: AttachWay) => void;
}) {
  const colors = useThemeColors();
  const { field: row } = useChatLook();
  const label = files ? "Add a picture or file" : "Add a picture";
  const plus = <Icon accessible={false} name="add" size={21} color={colors.fgMuted} />;
  const look = "items-center justify-center";
  if (useMobilePlatform() === "ios")
    return (
      <ActionMenu<AttachWay>
        title={label}
        actions={files ? [...ATTACH_WAYS, ATTACH_FILE] : ATTACH_WAYS}
        onAction={onAdd}
        accessibilityLabel={label}
        testID="chat-field-attach"
      >
        <View className={look} style={{ width: row, height: row }}>
          {plus}
        </View>
      </ActionMenu>
    );
  return (
    <Pressable
      testID="chat-field-attach"
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => onAdd()}
      className={`${look} active:opacity-70`}
      style={{ width: row, height: row }}
    >
      {plus}
    </Pressable>
  );
}

/** Dictates with a tap, and stops with the next one. It takes the place of Send while nothing is written (decision 0234). */
export function ChatFieldMic({
  recording,
  onPress,
}: {
  readonly recording: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const { field: row, circle } = useChatLook();
  return (
    <Pressable
      testID="chat-field-mic"
      accessibilityRole="button"
      accessibilityLabel={recording ? "Stop dictating" : "Dictate"}
      accessibilityState={{ selected: recording }}
      onPress={onPress}
      className="items-center justify-center active:opacity-70"
      style={{ width: row, height: row }}
    >
      {recording ? (
        <View
          className="items-center justify-center rounded-full bg-accent"
          style={{ width: circle, height: circle }}
        >
          <Icon accessible={false} name="stop" size={14} color={colors.fgOnAccent} />
        </View>
      ) : (
        <Icon accessible={false} name="mic-outline" size={22} color={colors.fgMuted} />
      )}
    </Pressable>
  );
}
