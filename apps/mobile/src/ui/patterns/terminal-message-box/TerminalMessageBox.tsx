// Message box of the terminal page (IOSTerminal board, decision 0200): a card above the key bar with the draft on top
// and one row of tools under it: Paste, Attach, Dictate, Send. The text grows to six lines, then scrolls. Return is a
// new line; only Send sends, and with an empty draft it presses Enter. A long press on Send can leave the Enter out.
// Pictures wait above the draft and go with it.
// Pure presentation: the caller owns the draft, the pictures, the paste control, dictation and what Send does.
import type { ReactNode, Ref } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
} from "react-native";

import { textSelectionColors } from "../../../platform/theme/palette.ts";
import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { hitSlopFor } from "../../foundation/hitTarget.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { ActionMenu } from "../action-menu/ActionMenu.tsx";
import { ContextMenu } from "../context-menu/ContextMenu.tsx";

const TOOL = 40;

export type TerminalAttachmentSource = "camera" | "library";

const ATTACH_ACTIONS = [
  { key: "camera", label: "Camera", systemImage: "camera" },
  { key: "library", label: "Photo library", systemImage: "photo" },
] as const;

export interface TerminalDictation {
  /** `preparing` until permission is settled and the recognizer runs. */
  readonly state: "idle" | "preparing" | "listening";
  /** While `preparing`: the speech model that has to arrive first. */
  readonly download?: { readonly language: string; readonly percent: number };
  readonly onToggle: () => void;
}

const NO_PICTURES: NonNullable<TerminalMessageBoxProps["pictures"]> = [];

/** Long press on Send. */
const SEND_ACTIONS = [
  { key: "send", label: "Send with Enter", systemImage: "return" },
  { key: "type", label: "Type without Enter", systemImage: "keyboard" },
] as const;

export interface TerminalMessageBoxProps {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly selection?: TextInputProps["selection"];
  readonly onSelectionChange?: TextInputProps["onSelectionChange"];
  /** Placeholder text, also the input's accessibility label. */
  readonly placeholder: string;
  readonly inputRef?: Ref<TextInputInstance>;
  /** Keeps the draft in view without editing, tools or Send (the terminal is gone). */
  readonly readOnly?: boolean;
  /** Short word in the tool row, such as `Unsent` while disconnected. */
  readonly statusLabel?: string | undefined;
  /** Extra row on top of the card (draft notices). */
  readonly header?: ReactNode;
  /** The system paste control; left out while pasting is not possible. */
  readonly paste?: ReactNode;
  readonly onAttach: (source: TerminalAttachmentSource) => void;
  /** Pictures that are sent with the draft. */
  readonly pictures?: readonly { readonly id: string; readonly uri: string }[];
  readonly onRemovePicture: (id: string) => void;
  /** Left out where this device cannot dictate. */
  readonly dictation?: TerminalDictation | undefined;
  /** `enter` is false for `Type without Enter`, which only puts the draft into the terminal. */
  readonly onSend: (enter: boolean) => void;
  readonly ready: boolean;
  readonly sending?: boolean;
  readonly sendLabel: string;
  readonly testID?: string;
}

export function TerminalMessageBox({
  value,
  onChangeText,
  selection,
  onSelectionChange,
  placeholder,
  inputRef,
  readOnly = false,
  statusLabel: status,
  header,
  paste,
  onAttach,
  pictures = NO_PICTURES,
  onRemovePicture,
  dictation,
  onSend,
  ready,
  sending = false,
  sendLabel,
  testID = "terminal-message-box",
}: TerminalMessageBoxProps) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const recording = dictation !== undefined && dictation.state !== "idle";
  const disabled = readOnly || !ready || sending;
  return (
    <View
      testID={testID}
      className="rounded-[26px] border-[0.5px] border-line bg-surface-float px-[14px] pb-[6px] pt-[12px]"
    >
      {header !== undefined && <View className="pb-[8px]">{header}</View>}
      {pictures.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          className="mb-[8px] h-[62px] grow-0"
          contentContainerClassName="gap-[8px]"
        >
          {pictures.map(({ id, uri }, index) => (
            <View key={id} className="h-[62px] w-[62px]">
              <Image
                accessibilityLabel={`Picture ${String(index + 1)}`}
                source={{ uri }}
                resizeMode="cover"
                className="h-[62px] w-[62px] rounded-[10px]"
              />
              {!readOnly && !sending && (
                <Pressable
                  testID={`${testID}-remove-${id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove picture ${String(index + 1)}`}
                  hitSlop={hitSlopFor(18)}
                  onPress={() => onRemovePicture(id)}
                  className="absolute right-[3px] top-[3px] h-[18px] w-[18px] items-center justify-center rounded-full bg-fill-primary active:opacity-60"
                >
                  <Icon accessible={false} name="close" size={9} color={colors.fgOnPrimary} />
                </Pressable>
              )}
            </View>
          ))}
        </ScrollView>
      )}
      {dictation?.state === "preparing" && (
        <Text
          testID={`${testID}-preparing`}
          accessibilityLiveRegion="polite"
          className="mb-[8px] text-label font-semibold text-fg-muted"
        >
          {dictation.download
            ? `Downloading ${dictation.download.language} speech… ${String(dictation.download.percent)}%`
            : "Getting ready…"}
        </Text>
      )}
      <TextInput
        ref={inputRef}
        testID={`${testID}-input`}
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colors.fgMuted}
        {...textSelectionColors(colors, platform)}
        value={value}
        onChangeText={onChangeText}
        selection={selection}
        onSelectionChange={onSelectionChange}
        editable={!readOnly && !recording}
        multiline
        disableFullscreenUI
        // Suggestions and corrections help with prose; the host keeps quotes and dashes as they were typed.
        autoCapitalize="none"
        autoCorrect
        spellCheck={false}
        smartInsertDelete={false}
        className={`${platform === "ios" ? "max-h-[126px]" : "max-h-[144px]"} p-0 text-callout text-fg`}
        style={{ textAlignVertical: "top" }}
      />
      <View className="mt-[8px] h-[40px] flex-row items-center gap-[4px]">
        {!readOnly && paste !== undefined && (
          <View className="h-[40px] w-[40px] items-center justify-center">{paste}</View>
        )}
        {!readOnly && (
          <ActionMenu
            title="Attach"
            actions={ATTACH_ACTIONS}
            onAction={onAttach}
            accessibilityLabel="Attach"
            testID={`${testID}-attach`}
          >
            <View className="h-[40px] w-[40px] items-center justify-center">
              <Icon accessible={false} name="attach" size={20} color={colors.fgMuted} />
            </View>
          </ActionMenu>
        )}
        <View className="min-w-0 flex-1 px-[4px]">
          {(status !== undefined || dictation?.state === "listening") && (
            <Text
              testID={`${testID}-status`}
              accessibilityLiveRegion="polite"
              numberOfLines={1}
              className={`text-label ${dictation?.state === "listening" ? "font-semibold text-accent" : "text-fg-muted"}`}
            >
              {dictation?.state === "listening" ? "Listening…" : status}
            </Text>
          )}
        </View>
        {!readOnly && dictation !== undefined && (
          <Pressable
            testID={`${testID}-dictate`}
            accessibilityRole="button"
            accessibilityLabel={recording ? "Stop dictating" : "Dictate"}
            accessibilityState={{ selected: recording }}
            hitSlop={hitSlopFor(TOOL)}
            onPress={dictation.onToggle}
            className={`h-[40px] w-[40px] items-center justify-center rounded-full border-[0.5px] active:opacity-60 ${
              recording ? "border-accent bg-accent" : "border-line"
            }`}
          >
            <Icon
              accessible={false}
              name={recording ? "stop" : "mic"}
              size={recording ? 14 : 18}
              color={recording ? colors.fgOnAccent : colors.fg}
            />
          </Pressable>
        )}
        {!readOnly && disabled && (
          <View
            testID={`${testID}-send`}
            accessible
            accessibilityRole="button"
            accessibilityLabel={sendLabel}
            accessibilityState={{ disabled, busy: sending }}
            className={`h-[40px] w-[40px] items-center justify-center rounded-full ${
              sending ? "bg-fill-primary" : "bg-fill-strong"
            }`}
          >
            {sending ? (
              <ActivityIndicator color={colors.fgOnPrimary} />
            ) : (
              <Icon accessible={false} name="return-up-back" size={18} color={colors.fgDisabled} />
            )}
          </View>
        )}
        {!readOnly && !disabled && (
          <View className="h-[40px] w-[40px]">
            <ContextMenu
              title="Send"
              actions={SEND_ACTIONS}
              onAction={(key) => onSend(key === "send")}
              onPress={() => onSend(true)}
              accessibilityLabel={sendLabel}
              testID={`${testID}-send`}
            >
              <View className="h-[40px] w-[40px] items-center justify-center rounded-full bg-fill-primary">
                <Icon
                  accessible={false}
                  name="return-up-back"
                  size={18}
                  color={colors.fgOnPrimary}
                />
              </View>
            </ContextMenu>
          </View>
        )}
      </View>
    </View>
  );
}
