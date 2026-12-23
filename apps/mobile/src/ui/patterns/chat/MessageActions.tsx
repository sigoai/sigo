// Action menu for a message: renders entries strictly from caller-computed `actions` without checking permissions in the UI.
// Top row has quick reactions + "+" to open the system emoji keyboard; below are Copy / Reply / Edit / Remove / Report.
// Source-specific menu items are appended by the shell via `menuExtras`. Content is placed inside a screen-owned sheet.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import { textSelectionColors } from "../../../platform/theme/palette.ts";
import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import type { ChatAction, ChatReaction } from "./chatTypes.ts";

/** Full emoji picker = system emoji keyboard: an input accepting only the first emoji character, reacting immediately and closing the sheet. */
export function firstEmojiOf(text: string): string | null {
  const chars = Array.from(text.trim());
  if (chars.length === 0) return null;
  let cluster = chars[0] ?? "";
  let index = 1;
  while (index < chars.length) {
    const char = chars[index] ?? "";
    const codePoint = char.codePointAt(0) ?? 0;
    if (
      codePoint === 0xfe0f ||
      codePoint === 0xfe0e ||
      (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff)
    ) {
      cluster += char;
      index += 1;
      continue;
    }
    if (char === "\u200d" && index + 1 < chars.length) {
      cluster += char + (chars[index + 1] ?? "");
      index += 2;
      continue;
    }
    break;
  }
  return cluster;
}

export interface ChatMessageActionLabels {
  /** Remove action label. */
  readonly remove?: string;
  /** Report author action label. */
  readonly reportAuthor?: string;
  /** Save as skill action label. */
  readonly saveSkill?: string;
}

export function MessageActions({
  actions,
  reactions,
  quickReactions,
  labels,
  menuExtras,
  onAction,
  onReact,
  onClose,
}: {
  readonly actions: readonly ChatAction[];
  readonly reactions: readonly ChatReaction[];
  /** Top-row quick reactions. */
  readonly quickReactions: readonly string[];
  readonly labels?: ChatMessageActionLabels;
  /** Source-specific menu items; `close` dismisses the menu. */
  readonly menuExtras?: (close: () => void) => ReactNode;
  readonly onAction: (action: ChatAction) => void;
  readonly onReact: (emoji: string) => void;
  readonly onClose: () => void;
}) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const [moreOpen, setMoreOpen] = useState(false);
  const [emojiDraft, setEmojiDraft] = useState("");
  const emojiInput = useRef<ComponentRef<typeof TextInput> | null>(null);
  useEffect(() => {
    if (moreOpen) emojiInput.current?.focus();
  }, [moreOpen]);
  const has = (action: ChatAction) => actions.includes(action);
  const run = (action: ChatAction) => {
    setMoreOpen(false);
    setEmojiDraft("");
    onClose();
    onAction(action);
  };
  const react = (emoji: string) => {
    setMoreOpen(false);
    setEmojiDraft("");
    onClose();
    onReact(emoji);
  };
  const namedReactions: Readonly<Record<string, string>> = {
    "👍": "Thumbs up",
    "❤️": "Heart",
    "😂": "Laugh",
    "😮": "Surprised",
    "😢": "Sad",
    "🙏": "Thanks",
  };
  const reactionLabel = (emoji: string) => namedReactions[emoji] ?? `React with ${emoji}`;
  const activeOf = (emoji: string) =>
    reactions.some((reaction) => reaction.emoji === emoji && reaction.mine);
  const close = () => {
    setMoreOpen(false);
    setEmojiDraft("");
    onClose();
  };
  return (
    <View testID="chat-message-actions" className="gap-4">
      <Text accessibilityRole="header" className="text-center text-title font-semibold text-fg">
        Message
      </Text>
      <View className="gap-4 px-gutter pb-6">
        {has("discard") ? (
          <ActionGroup>
            <ActionRow
              testID="chat-action-discard"
              icon="trash-outline"
              label="Delete"
              tone="destructive"
              onPress={() => run("discard")}
            />
          </ActionGroup>
        ) : (
          <>
            {has("react") && (
              <View className="flex-row justify-between">
                {quickReactions.map((emoji) => {
                  const active = activeOf(emoji);
                  return (
                    <Pressable
                      key={emoji}
                      testID={`chat-react-${emoji}`}
                      accessibilityRole="button"
                      accessibilityLabel={reactionLabel(emoji)}
                      accessibilityState={{ selected: active }}
                      onPress={() => react(emoji)}
                      className={`h-[44px] w-[44px] items-center justify-center rounded-full ${
                        active ? "border border-accent bg-accent/10" : "bg-fill-regular"
                      }`}
                    >
                      <Text className="text-title">{emoji}</Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  testID="chat-more-reactions"
                  accessibilityRole="button"
                  accessibilityLabel="More reactions"
                  accessibilityState={{ expanded: moreOpen }}
                  onPress={() => setMoreOpen((value) => !value)}
                  className="h-[44px] w-[44px] items-center justify-center rounded-full bg-fill-regular"
                >
                  <Icon name="add" size={20} color={colors.fgMuted} />
                </Pressable>
              </View>
            )}
            {has("react") && moreOpen && (
              <TextInput
                ref={emojiInput}
                testID="chat-emoji-input"
                accessibilityLabel="More reactions"
                placeholderTextColor={colors.fgSubtle}
                {...textSelectionColors(colors, platform)}
                value={emojiDraft}
                onChangeText={(text) => {
                  setEmojiDraft(text);
                  const emoji = firstEmojiOf(text);
                  if (emoji !== null) react(emoji);
                }}
                className="h-[44px] rounded-full bg-fill-regular px-4 text-body text-fg"
              />
            )}
            <ActionGroup>
              {has("copy") && (
                <ActionRow
                  testID="chat-action-copy"
                  icon="copy-outline"
                  label="Copy"
                  onPress={() => run("copy")}
                />
              )}
              {has("save-skill") && (
                <ActionRow
                  testID="chat-action-save-skill"
                  icon="sparkles-outline"
                  label={labels?.saveSkill ?? "Save as skill"}
                  onPress={() => run("save-skill")}
                />
              )}
              {has("reply") && (
                <ActionRow
                  testID="chat-action-reply"
                  icon="arrow-undo-outline"
                  label="Reply"
                  onPress={() => run("reply")}
                />
              )}
              {has("edit") && (
                <ActionRow
                  testID="chat-action-edit"
                  icon="create-outline"
                  label="Edit"
                  onPress={() => run("edit")}
                />
              )}
              {has("remove") && (
                <ActionRow
                  testID="chat-action-remove"
                  icon="trash-outline"
                  label={labels?.remove ?? "Remove…"}
                  tone="destructive"
                  onPress={() => run("remove")}
                />
              )}
              {has("report") && (
                <ActionRow
                  testID="chat-action-report"
                  icon="alert-circle-outline"
                  label="Report…"
                  tone="destructive"
                  onPress={() => run("report")}
                />
              )}
              {has("report-author") && (
                <ActionRow
                  testID="chat-action-report-author"
                  icon="person-circle-outline"
                  label={labels?.reportAuthor ?? "Report author…"}
                  tone="destructive"
                  onPress={() => run("report-author")}
                />
              )}
            </ActionGroup>
            {menuExtras !== undefined && <ActionGroup>{menuExtras(close)}</ActionGroup>}
          </>
        )}
      </View>
    </View>
  );
}

function ActionGroup({ children }: { readonly children: ReactNode }) {
  return <View className="overflow-hidden rounded-card bg-surface-card">{children}</View>;
}

function ActionRow({
  testID,
  icon,
  label,
  tone = "default",
  onPress,
}: {
  readonly testID: string;
  readonly icon: IconName;
  readonly label: string;
  readonly tone?: "default" | "destructive";
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="min-h-[48px] flex-row items-center gap-3 border-b border-line-hair px-gutter"
    >
      <Icon name={icon} size={20} color={tone === "destructive" ? colors.danger : colors.fg} />
      <Text className={`text-body ${tone === "destructive" ? "text-danger" : "text-fg"}`}>
        {label}
      </Text>
    </Pressable>
  );
}
