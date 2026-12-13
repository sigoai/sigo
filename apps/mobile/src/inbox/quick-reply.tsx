import { useAccountInbox } from "@sigo/environment/headless";
import type {
  InboxEntry,
  InboxMarkAction,
  InboxRequest,
  QuickReplyKey,
} from "@sigo/terminals/contract";
import { useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTerminalPalette } from "../platform/theme/useTerminalPalette.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, MIN_HIT_TARGET, SkeletonList, type IconName } from "../ui/index.ts";
import type { AccountInboxFeed } from "./account-inbox-feed.ts";
import { elapsed, isOffline } from "./inbox-view.ts";
import { KEY_ROWS, keyGlyph, keyLabel } from "./quick-reply-view.ts";
import { StaleRequestPanel } from "./stale-request.tsx";
import { useQuickReply } from "./use-quick-reply.ts";

// Quick reply (IOSQuickReply): opened by long-pressing a Needs you entry in Inbox. Shows the last lines of the terminal, then 1-3, Enter, Esc,
// or a text reply without highlighting any option. Sending triggers implicit Take control from this device, delivered only after the computer verifies
// the request is still active; otherwise transitions to Stale request (IOSStateStale). Bottom menu offers non-destructive actions: Mark as read, Remind in 1 hour, Show in Space, Mute.
// In wide windows (iPad split), `inline` renders inside the right pane without a modal sheet while preserving verification, stale panel, and send flow.

const THIS_DEVICE =
  Platform.OS === "ios" ? (Platform.isPad ? "this iPad" : "this iPhone") : "this phone";

type MenuAction = InboxMarkAction | "space";

function menuItems(entry: InboxEntry) {
  const items: { key: MenuAction; label: string; icon: IconName; warn?: boolean }[] = [];
  if (!entry.mark.read)
    items.push({ key: "read", label: "Mark as read", icon: "checkmark-circle-outline" });
  if (entry.mark.snoozedUntil === null)
    items.push({ key: "snooze", label: "Remind in 1 hour", icon: "time-outline" });
  items.push({ key: "space", label: "Show in Spaces", icon: "browsers-outline" });
  items.push(
    entry.mark.muted
      ? { key: "unmute", label: "Unmute this terminal", icon: "notifications-outline" }
      : { key: "mute", label: "Mute this terminal", icon: "notifications-off-outline", warn: true },
  );
  return items;
}

export function QuickReply({
  service,
  feed,
  entry,
  request,
  computerName,
  now,
  onClose,
  onOpenTerminal,
  onMark,
  onShowInSpaces,
  inline = false,
}: {
  service: URL;
  feed: AccountInboxFeed;
  entry: InboxEntry;
  request: InboxRequest;
  computerName: string;
  now: number;
  onClose: () => void;
  onOpenTerminal: () => void;
  onMark: (action: InboxMarkAction) => void;
  onShowInSpaces: () => void;
  /** Render inline in the iPad right pane instead of using a Modal. */
  inline?: boolean;
}) {
  const colors = useThemeColors();
  const terminalColors = useTerminalPalette();
  const [text, setText] = useState("");
  const inboxes = useAccountInbox(feed);
  const computer = inboxes.find(({ computer }) => computer.id === entry.reference.environmentId);
  const online = !!computer && !isOffline(computer);
  const connectionToken = () => feed.connectionToken(entry.reference.environmentId);
  const reply = useQuickReply(service, entry.reference, request, onClose, online, connectionToken);
  const { view } = reply;

  function choose(action: MenuAction) {
    if (action !== "space" && !connectionToken()) return;
    onClose();
    if (action === "space") onShowInSpaces();
    else onMark(action);
  }

  function openCheckedTerminal() {
    if (connectionToken()) onOpenTerminal();
  }

  function sendText() {
    const value = text.trim();
    if (online && value) reply.reply({ kind: "text", text: value }, () => setText(""));
  }

  if (online && view.kind === "stale") {
    const stale = (
      <StaleRequestPanel
        stale={view.stale}
        message={entry.message}
        askedAt={request.blockedAt}
        computerName={computerName}
        cwd={entry.cwd}
        now={now}
        onOpenTerminal={openCheckedTerminal}
        onBack={onClose}
      />
    );
    return inline ? (
      <View style={[styles.fill, { backgroundColor: colors.surfaceCanvas }]}>{stale}</View>
    ) : (
      <Modal visible animationType="slide" onRequestClose={onClose}>
        <SafeAreaView style={[styles.fill, { backgroundColor: colors.surfaceCanvas }]}>
          {stale}
        </SafeAreaView>
      </Modal>
    );
  }

  const disabled = !online || view.kind !== "current" || reply.sending;
  const key = (value: QuickReplyKey) => (
    <Pressable
      key={value}
      testID={`quick-reply-key-${value}`}
      accessibilityRole="button"
      accessibilityLabel={keyLabel(value)}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => reply.reply({ kind: "key", key: value })}
      style={[styles.key, { backgroundColor: colors.fillKey }, disabled && styles.dim]}
    >
      <Text className="text-body text-fg font-mono-medium">{keyGlyph(value)}</Text>
    </Pressable>
  );

  const content = (
    <>
      <View
        accessibilityLabel={`Quick reply ${entry.title}`}
        testID="quick-reply"
        style={[
          styles.card,
          { backgroundColor: colors.surfaceCard, borderColor: colors.lineOverlayDivider },
        ]}
      >
        <View style={styles.header}>
          <View style={[styles.dot, { backgroundColor: colors.statusAttention }]} />
          <View style={styles.heading}>
            <Text numberOfLines={1} className="text-title font-semibold text-fg">
              {entry.title}
            </Text>
            <Text className="text-label text-fg-subtle">
              {`${computerName} · waited ${elapsed(request.blockedAt, now)}`}
            </Text>
          </View>
          <Button size="small" variant="secondary" onPress={openCheckedTerminal} disabled={!online}>
            Full terminal
          </Button>
        </View>
        {!online && (
          <View style={styles.inset}>
            <Callout tone="warning" alert>
              {computer?.refused ??
                "Connection to this computer was lost. You can reply once reconnected."}
            </Callout>
          </View>
        )}
        {online && view.kind === "loading" && (
          <SkeletonList
            count={1}
            accessibilityLabel="Verifying request"
            itemClassName="h-[120px] w-full rounded-card"
            className="px-3"
          />
        )}
        {online && view.kind === "failed" && (
          <View style={styles.inset}>
            <Callout
              tone="destructive"
              alert
              action={{ label: "Retry", onPress: reply.reload }}
              testID="quick-reply-failed"
            >
              Could not reach this computer. Nothing was sent.
            </Callout>
          </View>
        )}
        {online && view.kind === "current" && (
          <Text
            testID="quick-reply-tail"
            style={[
              styles.tail,
              {
                backgroundColor: terminalColors.background,
                color: terminalColors.foreground,
              },
            ]}
            className="font-mono text-caption"
          >
            {view.tail.join("\n") || " "}
          </Text>
        )}
        <View accessibilityRole="toolbar" accessibilityLabel="Send keys" style={styles.keys}>
          {KEY_ROWS.map((row) => (
            <View key={row.join()} style={styles.keyRow}>
              {row.map(key)}
            </View>
          ))}
        </View>
        <View style={[styles.compose, { backgroundColor: colors.fillKey }]}>
          <TextInput
            testID="quick-reply-text"
            accessibilityLabel="Reply"
            placeholder="Or type a reply…"
            placeholderTextColor={colors.fgSubtle}
            style={styles.input}
            className="text-callout text-fg"
            value={text}
            onChangeText={setText}
            editable={!reply.sending}
            returnKeyType="send"
            onSubmitEditing={sendText}
            maxLength={1000}
          />
          <Pressable
            testID="quick-reply-send"
            accessibilityRole="button"
            accessibilityLabel="Send"
            accessibilityState={{ disabled: disabled || !text.trim() }}
            disabled={disabled || !text.trim()}
            onPress={sendText}
            style={[
              styles.send,
              { backgroundColor: colors.fillPrimary },
              (disabled || !text.trim()) && styles.dim,
            ]}
          >
            <Icon accessible={false} name="arrow-up" size={18} color={colors.fgOnPrimary} />
          </Pressable>
        </View>
        {reply.unconfirmed && (
          <View style={styles.inset}>
            <Callout tone="warning" alert testID="quick-reply-unconfirmed">
              Could not confirm delivery. Open the full terminal to check before retrying.
            </Callout>
          </View>
        )}
        <Text style={styles.note} className="text-caption text-fg-subtle">
          {`Sent from ${THIS_DEVICE} on tap. ${computerName} shows who replied.`}
        </Text>
      </View>
      <View
        accessibilityLabel="More actions"
        style={[
          styles.menu,
          { backgroundColor: colors.surfaceFloat, borderColor: colors.lineOverlayDivider },
        ]}
      >
        {menuItems(entry).map((item, index, items) => (
          <Pressable
            key={item.key}
            testID={`quick-reply-menu-${item.key}`}
            accessibilityRole="button"
            disabled={!online && item.key !== "space"}
            accessibilityState={{ disabled: !online && item.key !== "space" }}
            onPress={() => choose(item.key)}
            style={[
              styles.menuRow,
              index < items.length - 1 && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.line,
              },
            ]}
          >
            <Text
              className={`flex-1 text-title ${item.warn ? "text-status-attention" : "text-fg"}`}
            >
              {item.label}
            </Text>
            <Icon
              accessible={false}
              name={item.icon}
              size={18}
              color={item.warn ? colors.statusAttention : colors.fg}
            />
          </Pressable>
        ))}
      </View>
    </>
  );

  if (inline)
    return (
      <ScrollView
        style={[styles.fill, { backgroundColor: colors.surfaceGrouped }]}
        contentContainerStyle={styles.inline}
        keyboardShouldPersistTaps="handled"
      >
        {content}
        <Button size="regular" variant="secondary" testID="quick-reply-close" onPress={onClose}>
          Close quick reply
        </Button>
      </ScrollView>
    );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <SafeAreaView style={[styles.fill, { backgroundColor: colors.fillScrim }]}>
        <KeyboardAvoidingView behavior="padding" style={styles.fill}>
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
            {content}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close quick reply"
              testID="quick-reply-close"
              style={styles.fill}
              onPress={onClose}
            />
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1, paddingTop: 36, paddingHorizontal: 12, paddingBottom: 24, gap: 12 },
  /** Right-pane inline layout: centered width-capped card followed by menu and close button. */
  inline: {
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
    paddingTop: 24,
    paddingHorizontal: 20,
    paddingBottom: 24,
    gap: 12,
  },
  card: { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", gap: 10, padding: 16, paddingBottom: 10 },
  dot: { width: 8, height: 8, borderRadius: 999 },
  heading: { flex: 1, minWidth: 0 },
  inset: { paddingHorizontal: 12 },
  tail: {
    marginHorizontal: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    overflow: "hidden",
  },
  keys: { paddingTop: 12, paddingHorizontal: 12 },
  keyRow: { flexDirection: "row", gap: 8 },
  key: {
    flex: 1,
    minWidth: MIN_HIT_TARGET,
    minHeight: MIN_HIT_TARGET,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  dim: { opacity: 0.5 },
  compose: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 46,
    marginTop: 10,
    marginHorizontal: 12,
    paddingLeft: 14,
    paddingRight: 4,
    borderRadius: 23,
  },
  send: {
    width: 38,
    height: 38,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  input: { flex: 1, minWidth: 0, paddingVertical: 8 },
  note: { marginTop: 8, marginHorizontal: 16, marginBottom: 14 },
  menu: { width: 250, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  menuRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
  },
});
