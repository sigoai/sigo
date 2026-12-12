// Chat composer bar: multiline input + send / stop toggle. Circular send button sits inside the pill; when busy, it yields to an outer
// circular stop button. Outer container fades upward from the screen background and includes bottom safe area -- host positions it
// at the screen bottom floating over the message list (adding bottom padding via onLayout); keyboard avoidance remains the host container's responsibility.
// Pure presentation: caller decides when to send or stop; send button is disabled for blank drafts or ready=false while the input remains editable.
import { useState, type ReactNode, type Ref } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
  type TextInputInstance,
  type TextInputProps,
} from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { hitSlopFor } from "../../foundation/hitTarget.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { surfaceFade } from "../../foundation/surfaceFade.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import {
  ChatComposerHistoryList,
  ChatComposerSendMenu,
  type ChatComposerHistory,
  type ChatComposerSendOption,
} from "./ChatComposerMenus.tsx";

export type { ChatComposerHistory, ChatComposerSendOption } from "./ChatComposerMenus.tsx";

const NO_SEND_OPTIONS: readonly ChatComposerSendOption[] = [];

/** Minimum bottom spacing when there is no home indicator (or when the host subtracts safe area while keyboard is open). */
const MIN_BOTTOM = 12;

/** The input row crossfades with the terminal input switch (IOSTerminal `overlay=switching`); instant under Reduce Motion. */
const INPUT_FADE_IN = FadeIn.duration(motionDurations.inputSwitch);
const INPUT_FADE_OUT = FadeOut.duration(motionDurations.inputSwitch);

/** Selected or uploaded attachment. */
export interface ChatComposerAttachment {
  readonly fileName: string;
  /** Muted detail on the right: file size, or caller-provided "Uploading..." while in progress. */
  readonly detail: string;
  /** Line below the chip: security note, or limit/failure error. */
  readonly note: string;
  /** Error state: red border on chip and danger color for note. */
  readonly invalid?: boolean;
  readonly onRemove: () => void;
}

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
   * Long-pressing Send (or the screen reader's long-press action) opens these choices above the input row
   * (terminal: `Insert without Enter`, decision 0129 section 3). Omitted or empty = Send has no menu.
   */
  readonly sendOptions?: readonly ChatComposerSendOption[];
  /** History button in the input row and the list of recent sends it opens (decision 0129 section 7). */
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
  sendOptions = NO_SEND_OPTIONS,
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
  const readOnlyDraft = locked || readOnly;
  const disabled = readOnlyDraft || !ready || sending || (value.trim() === "" && !allowEmptySend);
  const [openMenu, setOpenMenu] = useState<"send" | "history">();
  const [historyEntries, setHistoryEntries] = useState<readonly string[]>([]);
  // Menus belong to the input row: they close whenever the row is hidden (terminal direct typing).
  const rowShown = inputHidden !== true;
  const canOfferOptions = !disabled && !busy && sendOptions.length > 0;
  const sendMenuOpen = openMenu === "send" && canOfferOptions && rowShown;
  const historyOpen = openMenu === "history" && history !== undefined && !readOnlyDraft && rowShown;
  const openSendOptions = () => setOpenMenu("send");
  const toggleHistory = () => {
    if (historyOpen || history === undefined) {
      setOpenMenu(undefined);
      return;
    }
    setHistoryEntries(history.load());
    setOpenMenu("history");
  };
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
        <View testID={`${testID}-upload`} className="gap-[6px] px-[4px]">
          <View
            testID={`${testID}-upload-chip`}
            className={`h-[36px] max-w-full flex-row items-center gap-[8px] self-start rounded-full bg-surface-card pl-[12px] pr-[4px] ${
              attachment.invalid ? "border border-danger" : ""
            }`}
          >
            <Icon
              name="document-text-outline"
              size={15}
              color={attachment.invalid ? colors.danger : colors.fgSubtle}
            />
            <Text
              testID={`${testID}-upload-name`}
              numberOfLines={1}
              className="min-w-0 shrink text-body font-semibold text-fg"
            >
              {attachment.fileName}
            </Text>
            <Text testID={`${testID}-upload-detail`} className="shrink-0 text-label text-fg-subtle">
              {attachment.detail}
            </Text>
            <Pressable
              testID={`${testID}-upload-remove`}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${attachment.fileName}`}
              onPress={attachment.onRemove}
              className="h-[28px] w-[28px] shrink-0 items-center justify-center"
            >
              <Icon name="close" size={12} color={colors.fgSubtle} />
            </Pressable>
          </View>
          <Text
            testID={`${testID}-upload-note`}
            className={`text-label ${attachment.invalid ? "text-danger" : "text-fg-subtle"}`}
          >
            {attachment.note}
          </Text>
        </View>
      )}
      {sendMenuOpen && (
        <ChatComposerSendMenu
          testID={testID}
          options={sendOptions}
          onChoose={(option) => {
            setOpenMenu(undefined);
            option.onPress();
          }}
        />
      )}
      {historyOpen && (
        <ChatComposerHistoryList
          testID={testID}
          label={history.listLabel}
          entries={historyEntries}
          onChoose={(text) => {
            setOpenMenu(undefined);
            history.onChoose(text);
          }}
        />
      )}
      <LayoutAnimationConfig skipEntering>
        {inputHidden !== true && (
          <Animated.View
            testID={`${testID}-row`}
            className="flex-row items-end gap-[8px]"
            {...(inputHidden !== undefined && { entering: INPUT_FADE_IN, exiting: INPUT_FADE_OUT })}
          >
            <View
              testID={`${testID}-pill`}
              className="min-h-[48px] flex-1 flex-row items-end gap-[8px] rounded-[24px] bg-surface-float py-[6px] pl-[16px] pr-[6px]"
            >
              {history !== undefined && !readOnlyDraft && (
                <Pressable
                  testID={`${testID}-history`}
                  accessibilityRole="button"
                  accessibilityLabel={history.label}
                  accessibilityState={{ expanded: historyOpen }}
                  onPress={toggleHistory}
                  className={`-ml-[10px] h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full ${
                    historyOpen ? "bg-fill-key-active" : ""
                  }`}
                >
                  <Icon
                    name="time-outline"
                    size={20}
                    color={historyOpen ? colors.fg : colors.fgMuted}
                  />
                </Pressable>
              )}
              {leadingAction ??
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
                ))}
              {field ?? (
                <TextInput
                  ref={inputRef}
                  testID={`${testID}-input`}
                  accessibilityLabel={placeholder}
                  placeholder={placeholder}
                  placeholderTextColor={colors.fgSubtle}
                  selectionColor={colors.fillPrimary}
                  value={locked ? "" : value}
                  onChangeText={(text) => {
                    if (openMenu === "send") setOpenMenu(undefined);
                    onChangeText(text);
                  }}
                  selection={selection}
                  onSelectionChange={onSelectionChange}
                  editable={!readOnlyDraft}
                  multiline
                  disableFullscreenUI
                  {...(onFocus && { onFocus })}
                  {...(returnSends && {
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
                  className="max-h-[128px] min-h-[36px] flex-1 py-[6px] text-title font-normal text-fg"
                />
              )}
              {statusLabel !== undefined && statusLabel !== "" && (
                <View className="h-[36px] shrink-0 justify-center pr-[2px]">
                  <Text testID={`${testID}-status`} className="text-label text-fg-subtle">
                    {statusLabel}
                  </Text>
                </View>
              )}
              {!busy && (
                <Pressable
                  testID={`${testID}-send`}
                  accessibilityRole="button"
                  accessibilityLabel={sending ? sendingLabel : sendLabel}
                  accessibilityState={disabled ? { disabled: true } : undefined}
                  disabled={disabled}
                  onPress={() => {
                    setOpenMenu(undefined);
                    onSend();
                  }}
                  {...(canOfferOptions && {
                    onLongPress: openSendOptions,
                    accessibilityActions: [{ name: "longpress", label: "Send options" }],
                    onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) => {
                      if (nativeEvent.actionName === "longpress") openSendOptions();
                    },
                  })}
                  hitSlop={hitSlopFor(36)}
                  className={`h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full ${
                    disabled && !sending ? "bg-fill-strong" : "bg-fill-primary active:opacity-60"
                  }`}
                >
                  {sending ? (
                    <ActivityIndicator color={colors.fgOnPrimary} />
                  ) : (
                    <Icon
                      name="arrow-up"
                      size={18}
                      color={disabled ? colors.fgDisabled : colors.fgOnPrimary}
                    />
                  )}
                </Pressable>
              )}
            </View>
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
      {footer}
    </View>
  );
}
