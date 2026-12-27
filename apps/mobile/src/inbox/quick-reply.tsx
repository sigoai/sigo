import { useAccountInbox } from "@sigo/environment/headless";
import type { InboxEntry, InboxMarkAction, InboxRequest } from "@sigo/terminals/contract";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useLoanAction } from "../lending/lending-context.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useTerminalPalette } from "../platform/theme/useTerminalPalette.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { chooseTerminalView } from "../storage/preferences-storage.ts";
import { Button, Callout, Icon, SkeletonList, type IconName } from "../ui/index.ts";
import type { AccountInboxFeed } from "./account-inbox-feed.ts";
import { elapsed, isOffline } from "./inbox-view.ts";
import { quickReplyStyles as styles } from "./quick-reply-styles.ts";
import { quickReplyMenuItems, type QuickReplyMenuAction } from "./quick-reply-view.ts";
import { StaleRequestPanel } from "./stale-request.tsx";
import { useRequestPreview } from "./use-request-preview.ts";
import { useWaitingChat } from "./waiting-answer.tsx";

// Quick reply (IOSQuickReply): opened by long-pressing a Needs you entry in Inbox. The end of the terminal, which opens
// it, then the answers in the agent's own words from the same service as the chat, or `Open chat` where they cannot be
// read (rule A4), then what does no harm: Mark as read, Remind in 1 hour, Show in Spaces, Mute. A request that was
// handled meanwhile shows as Stale request (IOSStateStale). In wide windows (iPad split), `inline` renders inside the
// right pane without a modal sheet.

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
  onShowInComputers,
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
  onShowInComputers: () => void;
  /** Render inline in the iPad right pane instead of using a Modal. */
  inline?: boolean;
}) {
  const colors = useThemeColors();
  const terminalColors = useTerminalPalette();
  const { reference } = entry;
  const inboxes = useAccountInbox(feed);
  const computer = inboxes.find(({ computer }) => computer.id === reference.environmentId);
  const online = !!computer && !isOffline(computer);
  const connected = () => feed.connectionToken(reference.environmentId) !== undefined;
  const { view, reload } = useRequestPreview(service, request, online);
  const current = online && view.kind === "current";
  const waiting = useWaitingChat(service, reference, online && view.kind !== "stale", onClose);
  const { answering, known, answered } = waiting;
  // The menu shows one question's answers; what has to be ticked or asked in turn is answered in the chat.
  const question =
    waiting.request && answering.count === 1 && !answering.question?.several
      ? answering.question
      : undefined;

  const loan = useLoanAction(entry);

  function choose(action: QuickReplyMenuAction) {
    if (action !== "space" && !connected()) return;
    onClose();
    if (action === "space") onShowInComputers();
    else onMark(action);
  }

  function openTerminal() {
    if (connected()) onOpenTerminal();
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
        onOpenTerminal={openTerminal}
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
        <Pressable
          testID="quick-reply-open"
          accessibilityRole="button"
          accessibilityLabel={`Open ${entry.title}`}
          accessibilityState={{ disabled: !online }}
          disabled={!online}
          onPress={openTerminal}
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
          </View>
          {current && (
            <Text
              testID="quick-reply-tail"
              style={[
                styles.tail,
                {
                  backgroundColor: terminalColors.background,
                  color: terminalColors.foreground,
                },
              ]}
              className="font-mono text-label"
            >
              {view.tail.join("\n") || " "}
            </Text>
          )}
        </Pressable>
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
            className="px-3 pb-3"
          />
        )}
        {online && view.kind === "failed" && (
          <View style={styles.inset}>
            <Callout
              tone="destructive"
              alert
              action={{ label: "Retry", onPress: reload }}
              testID="quick-reply-failed"
            >
              Could not reach this computer. Nothing was sent.
            </Callout>
          </View>
        )}
        {answering.problem !== "" && (
          <View style={styles.inset}>
            <Callout tone="destructive" alert testID="quick-reply-problem">
              {answering.problem}
            </Callout>
          </View>
        )}
      </View>
      <View
        accessibilityRole="menu"
        accessibilityLabel="Actions"
        style={[
          styles.menu,
          { backgroundColor: colors.surfaceFloat, borderColor: colors.lineOverlayDivider },
        ]}
      >
        {question && (
          <View accessibilityLabel="Options" testID="quick-reply-options">
            {question.options.map((option) => (
              <MenuRow
                key={option.id}
                testID={`quick-reply-option-${option.id}`}
                label={option.label}
                strong
                disabled={!answering.ready}
                onPress={() => answering.choose(option)}
              />
            ))}
          </View>
        )}
        {online && known && !question && !answered && (
          <MenuRow
            testID="quick-reply-open-chat"
            label="Open chat"
            icon="chatbubble-outline"
            strong
            onPress={() => {
              chooseTerminalView(reference, "chat");
              openTerminal();
            }}
          />
        )}
        {online && known && !answered && (
          <View style={[styles.separator, { backgroundColor: colors.lineHair }]} />
        )}
        {quickReplyMenuItems(entry).map((item) => (
          <MenuRow
            key={item.key}
            testID={`quick-reply-menu-${item.key}`}
            label={item.label}
            icon={item.icon}
            warn={item.warn}
            disabled={!online && item.key !== "space"}
            onPress={() => choose(item.key)}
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
      </View>
    </>
  );

  if (inline)
    return (
      <ScrollView
        style={[styles.fill, { backgroundColor: colors.surfaceGrouped }]}
        contentContainerStyle={styles.inline}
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
        <ScrollView contentContainerStyle={styles.scroll}>
          {content}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close quick reply"
            testID="quick-reply-close"
            style={styles.fill}
            onPress={onClose}
          />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

/** One thing to do; an answer keeps all its words and has no icon (rule A2). */
function MenuRow({
  label,
  icon,
  strong = false,
  warn = false,
  disabled = false,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly icon?: IconName;
  readonly strong?: boolean;
  readonly warn?: boolean | undefined;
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
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="active:bg-fill-selected"
      style={[styles.menuRow, !ios && styles.menuRowAndroid]}
    >
      {icon && (
        <Icon
          accessible={false}
          name={icon}
          size={20}
          color={warn ? colors.statusAttention : colors.fg}
        />
      )}
      <Text className={`flex-1 text-title ${weight} ${warn ? "text-status-attention" : "text-fg"}`}>
        {label}
      </Text>
    </Pressable>
  );
}
