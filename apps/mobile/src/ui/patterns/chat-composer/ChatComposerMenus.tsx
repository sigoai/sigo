// Menus the composer opens above its input row (SIGO-718, decision 0129 sections 3 and 7): the long-press Send options
// and the History list of recent sends. `useChatComposerMenus` keeps which one is open; callers own the actions.
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

/** One choice in the long-press Send menu (terminal: `Insert without Enter`). */
export interface ChatComposerSendOption {
  readonly label: string;
  /** Muted second line under the label. */
  readonly detail?: string;
  readonly icon?: IconName;
  readonly onPress: () => void;
}

/** History entry in the composer: recent sends recalled into the draft without sending. */
export interface ChatComposerHistory {
  /** History button label. */
  readonly label: string;
  /** Accessibility label of the list. */
  readonly listLabel: string;
  /** Recent sends, newest first; read when the list opens. */
  readonly load: () => readonly string[];
  readonly onChoose: (text: string) => void;
}

export function ChatComposerSendMenu({
  options,
  onChoose,
  testID,
}: {
  readonly options: readonly ChatComposerSendOption[];
  readonly onChoose: (option: ChatComposerSendOption) => void;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  return (
    <View
      testID={`${testID}-send-menu`}
      accessibilityRole="menu"
      accessibilityLabel="Send options"
      className="w-[250px] self-end rounded-[22px] bg-surface-float p-[6px]"
    >
      {options.map((option, index) => (
        <Pressable
          key={option.label}
          testID={`${testID}-send-option-${index}`}
          accessibilityRole="menuitem"
          accessibilityLabel={option.label}
          {...(option.detail !== undefined && { accessibilityHint: option.detail })}
          onPress={() => onChoose(option)}
          className="min-h-[52px] flex-row items-center gap-[12px] rounded-[14px] px-[12px] py-[6px] active:bg-fill-selected"
        >
          <Icon name={option.icon ?? "terminal-outline"} size={20} color={colors.fgMuted} />
          <View className="min-w-0 flex-1">
            <Text className="text-title font-normal text-fg">{option.label}</Text>
            {option.detail !== undefined && (
              <Text className="text-label text-fg-subtle">{option.detail}</Text>
            )}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

export function ChatComposerHistoryList({
  label,
  entries,
  onChoose,
  testID,
}: {
  readonly label: string;
  readonly entries: readonly string[];
  readonly onChoose: (text: string) => void;
  readonly testID: string;
}) {
  return (
    <View
      testID={`${testID}-history-list`}
      accessibilityRole="menu"
      accessibilityLabel={label}
      className="rounded-[22px] bg-surface-float p-[6px]"
    >
      {entries.length === 0 ? (
        <View className="h-[44px] justify-center px-[12px]">
          <Text className="text-body text-fg-subtle">No sends yet</Text>
        </View>
      ) : (
        entries.map((text, index) => (
          <Pressable
            // Entries can repeat; the position is their identity within one opened list.
            // oxlint-disable-next-line react/no-array-index-key -- repeated sends share the same text
            key={index}
            testID={`${testID}-history-item-${index}`}
            accessibilityRole="menuitem"
            onPress={() => onChoose(text)}
            className="h-[44px] flex-row items-center rounded-[14px] px-[12px] active:bg-fill-selected"
          >
            <Text numberOfLines={1} className="min-w-0 flex-1 text-title font-normal text-fg">
              {text}
            </Text>
          </Pressable>
        ))
      )}
    </View>
  );
}

const NO_SEND_OPTIONS: readonly ChatComposerSendOption[] = [];

export interface ChatComposerMenus {
  /** The open menu, rendered above the input row; undefined when none is open. */
  readonly menus: ReactNode;
  readonly historyOpen: boolean;
  /** Long-press Send handler; undefined while Send offers no options. */
  readonly openSendOptions: (() => void) | undefined;
  readonly toggleHistory: () => void;
  /** Typing closes the Send options (the draft they act on changed). */
  readonly onTyping: () => void;
  readonly close: () => void;
}

/**
 * Which composer menu is open. Both belong to the input row: they close whenever it is hidden (terminal direct
 * typing); the Send options also close as soon as Send cannot send, History while the draft is read-only.
 */
export function useChatComposerMenus({
  testID,
  sendOptions = NO_SEND_OPTIONS,
  history,
  canSend,
  readOnly,
  rowShown,
}: {
  readonly testID: string;
  readonly sendOptions?: readonly ChatComposerSendOption[] | undefined;
  readonly history?: ChatComposerHistory | undefined;
  readonly canSend: boolean;
  readonly readOnly: boolean;
  readonly rowShown: boolean;
}): ChatComposerMenus {
  const [openMenu, setOpenMenu] = useState<"send" | "history">();
  const [historyEntries, setHistoryEntries] = useState<readonly string[]>([]);
  const canOfferOptions = canSend && sendOptions.length > 0;
  const sendMenuOpen = openMenu === "send" && canOfferOptions && rowShown;
  const historyOpen = openMenu === "history" && history !== undefined && !readOnly && rowShown;
  const close = () => setOpenMenu(undefined);
  const toggleHistory = () => {
    if (historyOpen || history === undefined) {
      close();
      return;
    }
    setHistoryEntries(history.load());
    setOpenMenu("history");
  };
  const menus = sendMenuOpen ? (
    <ChatComposerSendMenu
      testID={testID}
      options={sendOptions}
      onChoose={(option) => {
        close();
        option.onPress();
      }}
    />
  ) : historyOpen ? (
    <ChatComposerHistoryList
      testID={testID}
      label={history.listLabel}
      entries={historyEntries}
      onChoose={(text) => {
        close();
        history.onChoose(text);
      }}
    />
  ) : undefined;
  return {
    menus,
    historyOpen,
    openSendOptions: canOfferOptions ? () => setOpenMenu("send") : undefined,
    toggleHistory,
    onTyping: () => {
      if (openMenu === "send") close();
    },
    close,
  };
}
