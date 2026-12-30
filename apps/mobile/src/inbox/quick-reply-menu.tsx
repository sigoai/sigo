// The two blocks of the menu of a held row (IOSQuickReply): the end of the terminal, and what can be done with it.
import type { ExtendedInboxMarkAction, InboxEntry } from "@sigo/terminals/contract";
import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { relayConnectionFor } from "../environment/relay.ts";
import { useLoanAction } from "../lending/lending-context.ts";
import { useElevations } from "../platform/theme/elevation.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useTerminalPalette } from "../platform/theme/useTerminalPalette.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { useTerminalSpaceName } from "../terminal-space.ts";
import { AgentMark, Icon, type IconName } from "../ui/index.ts";
import { folderName } from "./inbox-view.ts";
import { quickReplyStyles as styles } from "./quick-reply-styles.ts";
import { quickReplyMenuItems, type QuickReplyMenuAction } from "./quick-reply-view.ts";

/** How much of the end of a terminal it shows. */
const END_LINES = 10;

export interface QuickReplyActions {
  readonly service: URL;
  readonly entry: InboxEntry;
  readonly computerName: string;
  readonly onClose: () => void;
  readonly onOpenTerminal: () => void;
  readonly onMark: (action: ExtendedInboxMarkAction) => void;
  /** Shows its Space on the first page. */
  readonly onShowInComputers: () => void;
}

/** The end of the terminal, and under it what can be done. */
export function HeldMenu({
  service,
  entry,
  computerName,
  online,
  wide = false,
  right,
  end,
  note,
  first,
  last,
  onClose,
  onOpenTerminal,
  onMark,
  onShowInComputers,
}: QuickReplyActions & {
  readonly online: boolean;
  readonly wide?: boolean;
  readonly right: ReactNode;
  readonly end: readonly string[] | undefined;
  readonly note?: ReactNode;
  readonly first?: ReactNode;
  readonly last?: ReactNode;
}) {
  const colors = useThemeColors();
  const terminalColors = useTerminalPalette();
  const { overlay, rest } = useElevations();
  const ios = useMobilePlatform() === "ios";
  const { reference, title, agent, cwd } = entry;
  const place =
    useTerminalSpaceName(relayConnectionFor(service, reference.environmentId), reference) ??
    folderName(cwd) ??
    computerName;
  const loan = useLoanAction(entry);

  function choose(action: QuickReplyMenuAction) {
    onClose();
    if (action === "space") onShowInComputers();
    else onMark(action);
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <SafeAreaView style={[styles.fill, { backgroundColor: colors.fillScrim }]}>
        <ScrollView contentContainerStyle={styles.scroll} alwaysBounceVertical={false}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close the menu"
            testID="quick-reply-close"
            style={StyleSheet.absoluteFill}
            onPress={onClose}
          />
          <View
            testID="quick-reply"
            className={`bg-surface-modal ${ios ? "rounded-[26px]" : "rounded-[24px]"}`}
            style={{ boxShadow: overlay }}
          >
            <Pressable
              testID="quick-reply-open"
              accessibilityRole="button"
              accessibilityLabel={`Open ${title}`}
              accessibilityState={{ disabled: !online }}
              disabled={!online}
              onPress={onOpenTerminal}
            >
              <View className="flex-row items-center gap-[10px] px-[18px] pb-[12px] pt-[14px]">
                <AgentMark agent={agent} size={24} />
                <View className="min-w-0 flex-1">
                  <Text
                    numberOfLines={1}
                    className={`text-title text-fg ${ios ? "font-semibold" : "font-medium"}`}
                  >
                    {title}
                  </Text>
                  <Text numberOfLines={1} className="text-label text-fg-muted">
                    {place}
                  </Text>
                </View>
                {right}
              </View>
              {end && (
                <View
                  className="mx-[8px] mb-[8px] rounded-[18px] p-[12px]"
                  style={{ backgroundColor: terminalColors.background, boxShadow: rest }}
                >
                  <Text
                    testID="quick-reply-tail"
                    className="font-mono text-label"
                    style={{ color: terminalColors.foreground }}
                  >
                    {end.slice(-END_LINES).join("\n") || " "}
                  </Text>
                </View>
              )}
            </Pressable>
            {note !== undefined && <View className="px-[12px] pb-[12px]">{note}</View>}
          </View>
          <View
            accessibilityRole="menu"
            accessibilityLabel="Actions"
            className={`bg-surface-modal ${ios ? "rounded-[26px] py-[6px]" : "rounded-[16px] py-[8px]"}`}
            style={[styles.menu, wide && styles.menuWide, { boxShadow: overlay }]}
          >
            {first}
            {quickReplyMenuItems(entry).map(({ key, label, icon }) => (
              <MenuRow
                key={key}
                testID={`quick-reply-menu-${key}`}
                label={label}
                icon={icon}
                disabled={!online && key !== "space"}
                onPress={() => choose(key)}
              />
            ))}
            {loan && (
              <MenuRow
                testID="quick-reply-menu-loan"
                label={loan.label}
                icon="enter-outline"
                disabled={!online}
                onPress={() => {
                  onClose();
                  loan.run();
                }}
              />
            )}
            {last}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

/** One thing to do; an answer keeps all its words and has no icon (rule A2). */
export function MenuRow({
  label,
  icon,
  strong = false,
  disabled = false,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly icon?: IconName;
  readonly strong?: boolean;
  readonly disabled?: boolean;
  readonly testID: string;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const ios = useMobilePlatform() === "ios";
  const weight = strong ? (ios ? "font-semibold" : "font-medium") : "";
  return (
    <Pressable
      testID={testID}
      accessibilityRole="menuitem"
      // Without it the name of the icon is read first.
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`flex-row items-center gap-[14px] px-[18px] py-[12px] active:bg-fill-selected ${ios ? "min-h-[46px]" : "min-h-[48px]"}`}
    >
      {icon && (
        <Icon
          accessible={false}
          name={icon}
          size={20}
          color={disabled ? colors.fgDisabled : colors.fg}
        />
      )}
      <Text className={`flex-1 text-title ${weight} ${disabled ? "text-fg-disabled" : "text-fg"}`}>
        {label}
      </Text>
    </Pressable>
  );
}
