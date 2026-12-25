import { permissionPromptCard } from "@sigo/conversations/headless";
import { useAccountInbox } from "@sigo/environment/headless";
import {
  QUICK_REPLY_KEYS,
  type InboxEntry,
  type InboxMarkAction,
  type InboxRequest,
  type QuickReplyKey,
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
import { Button, Callout, Icon, RequestCard, SkeletonList } from "../ui/index.ts";
import type { AccountInboxFeed } from "./account-inbox-feed.ts";
import { elapsed, isOffline } from "./inbox-view.ts";
import { quickReplyStyles as styles } from "./quick-reply-styles.ts";
import {
  KEY_ROWS,
  keyGlyph,
  keyLabel,
  quickReplyMenuItems,
  type QuickReplyMenuAction,
} from "./quick-reply-view.ts";
import { StaleRequestPanel } from "./stale-request.tsx";
import { useQuickReply } from "./use-quick-reply.ts";

// Quick reply (IOSQuickReply): opened by long-pressing a Needs you entry in Inbox. Shows the last lines of the terminal, then 1-3, Enter, Esc,
// or a text reply without highlighting any option. Sending triggers implicit Take control from this device, delivered only after the computer verifies
// the request is still active; otherwise transitions to Stale request (IOSStateStale). Bottom menu offers non-destructive actions: Mark as read, Remind in 1 hour, Show in Space, Mute.
// In wide windows (iPad split), `inline` renders inside the right pane without a modal sheet while preserving verification, stale panel, and send flow.

const THIS_DEVICE =
  Platform.OS === "ios" ? (Platform.isPad ? "this iPad" : "this iPhone") : "this phone";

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

  function choose(action: QuickReplyMenuAction) {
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

  const permission =
    online && view.kind === "current" ? (view.permission ?? entry.permission) : undefined;
  const permissionCard = permission
    ? permissionPromptCard(
        `quick-reply:${entry.reference.coreId}:${entry.reference.terminalId}:${request.blockedAt}`,
        permission,
      )
    : undefined;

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
        {online && view.kind === "current" && permissionCard && (
          <View style={styles.inset}>
            <RequestCard
              waitedSince={request.blockedAt}
              now={now}
              question={permissionCard.question}
              options={permissionCard.options}
              {...(permissionCard.tool && { tool: permissionCard.tool })}
              others={0}
              onKey={(value) => {
                if ((QUICK_REPLY_KEYS as readonly string[]).includes(value)) {
                  reply.reply({ kind: "key", key: value as QuickReplyKey });
                } else openCheckedTerminal();
              }}
              onTerminal={openCheckedTerminal}
              onInbox={onClose}
            />
          </View>
        )}
        {online && view.kind === "current" && !permissionCard && (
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
        {!permissionCard && (
          <View accessibilityRole="toolbar" accessibilityLabel="Send keys" style={styles.keys}>
            {KEY_ROWS.map((row) => (
              <View key={row.join()} style={styles.keyRow}>
                {row.map(key)}
              </View>
            ))}
          </View>
        )}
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
        {reply.notSent && (
          <View style={styles.inset}>
            <Callout tone="warning" alert testID="quick-reply-not-sent">
              The connection to this computer changed. Nothing was sent; try again.
            </Callout>
          </View>
        )}
        {reply.askedAgain && (
          <View style={styles.inset}>
            <Callout tone="warning" alert testID="quick-reply-asked-again">
              The agent asks something else now. Nothing was sent; read the question again.
            </Callout>
          </View>
        )}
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
        {quickReplyMenuItems(entry).map((item, index, items) => (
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
