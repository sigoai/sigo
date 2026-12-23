// Chat composer bar: multiline input + send / stop toggle. Circular send button sits inside the pill; when busy, it yields to an outer
// circular stop button. Outer container fades upward from the screen background and includes bottom safe area -- host positions it
// at the screen bottom floating over the message list (adding bottom padding via onLayout); keyboard avoidance remains the host container's responsibility.
// Pure presentation: caller decides when to send or stop; send button is disabled for blank drafts or ready=false while the input remains editable.
import { useState, type ReactNode, type Ref } from "react";
import {
  Pressable,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type TextInputInstance,
  type TextInputProps,
} from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { textSelectionColors } from "../../../platform/theme/palette.ts";
import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { surfaceFade } from "../../foundation/surfaceFade.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import {
  ChatComposerAttachmentChip,
  type ChatComposerAttachment,
} from "./ChatComposerAttachmentChip.tsx";
import { ComposerIconButton, ComposerSendButton } from "./ChatComposerButtons.tsx";
import {
  useChatComposerMenus,
  type ChatComposerHistory,
  type ChatComposerSendOption,
} from "./ChatComposerMenus.tsx";

export type { ChatComposerAttachment } from "./ChatComposerAttachmentChip.tsx";
export type { ChatComposerHistory, ChatComposerSendOption } from "./ChatComposerMenus.tsx";

/** Height of the input capsule at one line; growth past it is reported by `onInputGrowth`. */
const LINE_HEIGHT = 48;

/** Minimum bottom spacing when there is no home indicator (or when the host subtracts safe area while keyboard is open). */
const MIN_BOTTOM = 12;

/** The input row crossfades with the terminal input switch (IOSTerminal `overlay=switching`); instant under Reduce Motion. */
const INPUT_FADE_IN = FadeIn.duration(motionDurations.inputSwitch);
const INPUT_FADE_OUT = FadeOut.duration(motionDurations.inputSwitch);

/** Leading attachment button inside the pill (hidden if omitted). */
export interface ChatComposerAttachmentAction {
  readonly label: string;
  readonly onPress: () => void;
}

export interface ChatComposerProps {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly selection?: TextInputProps["selection"];
  readonly onSelectionChange?: TextInputProps["onSelectionChange"];
  /** Placeholder text, also used as accessibility label. */
  readonly placeholder: string;
  readonly onSend: () => void;
  readonly onStop: () => void;
  /** Busy: replaces the send button with an outer circular stop button. */
  readonly busy: boolean;
  /** Ready to send (connection ready); when false, send button is dimmed while input remains editable. */
  readonly ready: boolean;
  /** Allow sending an empty draft. */
  readonly allowEmptySend?: boolean;
  /** Locked: non-editable and non-sendable; caller replaces `placeholder` with the lock reason. */
  readonly locked?: boolean;
  /** Read-only: preserves the draft as-is, non-editable and non-sendable; used when the terminal is gone but the user still needs to inspect the draft. */
  readonly readOnly?: boolean;
  /** Optional inline status label inside the input pill to the left of the send button (e.g., "Unsent" while disconnected). */
  readonly statusLabel?: string | undefined;
  /** Attachment chip above the input; null / omitted = no attachment. */
  readonly attachment?: ChatComposerAttachment | null;
  /** Attachment button inside the input; omitted = this composer does not support attachments. */
  readonly onPickUpload?: ChatComposerAttachmentAction;
  /** Native action requiring system gesture authorization placed in the attachment button slot. */
  readonly leadingAction?: ReactNode;
  /** Replaces the input inside the pill (e.g., skill chips inline in text); `value` remains the plain text sent. */
  readonly field?: ReactNode;
  /** Extra area above the pill (e.g., notices); omitted = none. */
  readonly header?: ReactNode;
  /** Extra area below the pill (the terminal page's input switch and key bar row); omitted = none. */
  readonly footer?: ReactNode;
  /**
   * Hides the input row while `header` and `footer` stay (terminal direct typing). When given, the row crossfades
   * as it shows and hides; omitted = always shown without motion.
   */
  readonly inputHidden?: boolean;
  /**
   * Line mode (decision 0128 section 5): the keyboard Return key is labeled `send` and sends, as the Send button
   * would. IME marked text is committed by the system without a submit, so Return then only commits.
   */
  readonly returnSends?: boolean;
  /**
   * Line and expanded heights over one draft (terminal message box, decision 0128 section 5). Expanded opens from the
   * expand button or on its own when the draft has a newline; it grows to six lines, Return inserts a newline, and its
   * toolbar holds History, `leadingAction` and Send.
   */
  readonly expandable?: boolean;
  /** Slot above the input at line height (terminal answer chips, decision 0128 section 4); hidden while expanded. */
  readonly answers?: ReactNode;
  /** How much taller than one line the input area (menus, answers and input) is, in points, on every layout. */
  readonly onInputGrowth?: (points: number) => void;
  /**
   * Long-pressing Send (or the screen reader's long-press action) opens these choices above the input row
   * (terminal: `Insert without Enter`, decision 0129 section 3). Omitted or empty = Send has no menu.
   */
  readonly sendOptions?: readonly ChatComposerSendOption[];
  /** History button in the expanded toolbar and the list of recent sends it opens (decision 0129 section 7). */
  readonly history?: ChatComposerHistory;
  /** Ref to the native text input, for hosts that move focus into it (terminal input switch). */
  readonly inputRef?: Ref<TextInputInstance>;
  readonly onFocus?: () => void;
  /** Sending / taking control: replaces the send button with a same-size spinner and prevents duplicate sends. */
  readonly sending?: boolean;
  /** Accessibility label while sending; defaults to "Sending". */
  readonly sendingLabel?: string;
  /** Input auto-capitalization policy; pass `none` for terminal input. */
  readonly autoCapitalize?: TextInputProps["autoCapitalize"];
  /** Input auto-correction; pass false for terminal input. */
  readonly autoCorrect?: boolean;
  /** Spell-check underlines and suggestions; pass false for terminal input. */
  readonly spellCheck?: boolean;
  /**
   * Smart punctuation; pass false for terminal input. Turns off iOS smart insert/delete and auto-correction too, because iOS
   * derives smart quotes and dashes from the auto-correction setting. IME and dictation are unaffected.
   */
  readonly smartPunctuation?: boolean;
  /** Upward fade base color when `placement="float"`; defaults to screen background, terminal page passes terminal background. */
  readonly fadeColor?: string;
  readonly sendLabel: string;
  /** Accessibility label for the stop button (no text rendered on the button). */
  readonly stopLabel: string;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  /** `float` (default): floats at screen bottom over the list with upward fade + bottom safe area; `inline`: embedded in content flow with only the pill. */
  readonly placement?: "float" | "inline";
  /** Naming prefix: input `${testID}-input`, buttons `${testID}-send` / `${testID}-stop`, attachment `${testID}-upload*`. */
  readonly testID: string;
}

export function ChatComposer({
  value,
  onChangeText,
  selection,
  onSelectionChange,
  placeholder,
  onSend,
  onStop,
  busy,
  ready,
  allowEmptySend = false,
  locked = false,
  readOnly = false,
  statusLabel,
  attachment = null,
  onPickUpload,
  leadingAction,
  field,
  header,
  footer,
  inputHidden,
  returnSends = false,
  expandable = false,
  answers,
  onInputGrowth,
  sendOptions,
  history,
  inputRef,
  onFocus,
  sending = false,
  sendingLabel = "Sending",
  autoCapitalize,
  autoCorrect,
  spellCheck,
  smartPunctuation = true,
  fadeColor,
  sendLabel,
  stopLabel,
  onLayout,
  placement = "float",
  testID,
}: ChatComposerProps) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const readOnlyDraft = locked || readOnly;
  const disabled = readOnlyDraft || !ready || sending || (value.trim() === "" && !allowEmptySend);
  const rowShown = inputHidden !== true;
  const [expandRequested, setExpandRequested] = useState(false);
  const multiLine = value.includes("\n");
  const expanded = expandable && (expandRequested || multiLine);
  const menus = useChatComposerMenus({
    testID,
    sendOptions,
    history: expanded ? history : undefined,
    canSend: !disabled && !busy,
    readOnly: readOnlyDraft,
    rowShown,
  });
  const send = !busy && (
    <ComposerSendButton
      testID={`${testID}-send`}
      label={sending ? sendingLabel : sendLabel}
      disabled={disabled}
      sending={sending}
      onPress={() => {
        menus.close();
        onSend();
      }}
      onOpenOptions={menus.openSendOptions}
    />
  );
  const status = statusLabel !== undefined && statusLabel !== "" && (
    <View className="h-[36px] shrink-0 justify-center pr-[2px]">
      <Text testID={`${testID}-status`} className="text-label text-fg-subtle">
        {statusLabel}
      </Text>
    </View>
  );
  const leading =
    leadingAction ??
    (onPickUpload !== undefined && (
      <Pressable
        testID={`${testID}-upload-pick`}
        accessibilityRole="button"
        accessibilityLabel={onPickUpload.label}
        onPress={onPickUpload.onPress}
        className="-ml-[10px] h-[36px] w-[36px] shrink-0 items-center justify-center"
      >
        <Icon name="add" size={22} color={colors.fg} />
      </Pressable>
    ));
  const input = field ?? (
    <TextInput
      ref={inputRef}
      testID={`${testID}-input`}
      accessibilityLabel={placeholder}
      placeholder={placeholder}
      placeholderTextColor={colors.fgSubtle}
      {...textSelectionColors(colors, platform)}
      value={locked ? "" : value}
      onChangeText={(text) => {
        menus.onTyping();
        onChangeText(text);
      }}
      selection={selection}
      onSelectionChange={onSelectionChange}
      editable={!readOnlyDraft}
      multiline
      disableFullscreenUI
      {...(onFocus && { onFocus })}
      {...(returnSends &&
        !expanded && {
          returnKeyType: "send" as const,
          submitBehavior: "submit" as const,
          onSubmitEditing: () => {
            if (!disabled) onSend();
          },
        })}
      {...(autoCapitalize !== undefined && { autoCapitalize })}
      {...(autoCorrect !== undefined && { autoCorrect })}
      {...(spellCheck !== undefined && { spellCheck })}
      {...(!smartPunctuation && { autoCorrect: false, smartInsertDelete: false })}
      className={`${expanded ? "max-h-[144px] min-h-[34px] py-[6px]" : "max-h-[128px] min-h-[36px] flex-1 py-[6px]"} text-title font-normal text-fg`}
    />
  );
  return (
    <View
      testID={testID}
      onLayout={onLayout}
      className={`gap-[10px] ${placement === "float" ? "px-gutter pt-[20px]" : ""}`}
      style={
        placement === "float"
          ? {
              paddingBottom: Math.max(insets.bottom, MIN_BOTTOM),
              experimental_backgroundImage: surfaceFade(
                fadeColor ?? colors.surfaceCanvas,
                "bottom",
                45,
              ),
            }
          : undefined
      }
    >
      {header}
      {attachment !== null && (
        <ChatComposerAttachmentChip attachment={attachment} testID={testID} />
      )}
      <View
        testID={`${testID}-input-area`}
        className="gap-[10px]"
        {...(onInputGrowth && {
          onLayout: ({ nativeEvent }: LayoutChangeEvent) =>
            onInputGrowth(Math.max(0, nativeEvent.layout.height - LINE_HEIGHT)),
        })}
      >
        {menus.menus}
        {rowShown && !expanded && answers}
        <LayoutAnimationConfig skipEntering>
          {rowShown && (
            <Animated.View
              testID={`${testID}-row`}
              className="flex-row items-end gap-[8px]"
              {...(inputHidden !== undefined && {
                entering: INPUT_FADE_IN,
                exiting: INPUT_FADE_OUT,
              })}
            >
              {expanded ? (
                <View
                  testID={`${testID}-pill`}
                  className="flex-1 gap-[10px] rounded-[24px] bg-surface-float px-[12px] pb-[8px] pt-[6px]"
                >
                  {input}
                  <View
                    testID={`${testID}-toolbar`}
                    accessibilityRole="toolbar"
                    accessibilityLabel="Message tools"
                    className="-mx-[6px] flex-row items-center gap-[2px]"
                  >
                    {history !== undefined && !readOnlyDraft && (
                      <ComposerIconButton
                        testID={`${testID}-history`}
                        label={history.label}
                        icon="time-outline"
                        size={40}
                        active={menus.historyOpen}
                        onPress={menus.toggleHistory}
                      />
                    )}
                    {leading}
                    <View className="flex-1" />
                    {!multiLine && (
                      <ComposerIconButton
                        testID={`${testID}-collapse`}
                        label="Collapse message box"
                        icon="chevron-down"
                        size={40}
                        onPress={() => setExpandRequested(false)}
                      />
                    )}
                    {status}
                    {send}
                  </View>
                </View>
              ) : (
                <View
                  testID={`${testID}-pill`}
                  className="min-h-[48px] flex-1 flex-row items-end gap-[8px] rounded-[24px] bg-surface-float py-[6px] pl-[16px] pr-[6px]"
                >
                  {expandable && !readOnlyDraft && (
                    <View className="-ml-[10px]">
                      <ComposerIconButton
                        testID={`${testID}-expand`}
                        label="Expand message box"
                        icon="chevron-up"
                        size={36}
                        onPress={() => setExpandRequested(true)}
                      />
                    </View>
                  )}
                  {leading}
                  {input}
                  {status}
                  {send}
                </View>
              )}
              {busy && (
                <Pressable
                  testID={`${testID}-stop`}
                  accessibilityRole="button"
                  accessibilityLabel={stopLabel}
                  onPress={onStop}
                  className="h-[48px] w-[48px] items-center justify-center rounded-full bg-fill-regular active:opacity-60"
                >
                  <Icon name="stop" size={16} color={colors.fg} />
                </Pressable>
              )}
            </Animated.View>
          )}
        </LayoutAnimationConfig>
      </View>
      {footer}
    </View>
  );
}
