import {
  QUICK_REPLY_KEYS,
  sameTerminalReference,
  type InboxEntry,
  type InboxMarkAction,
  type InboxSection,
  type QuickReplyKey,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  Callout,
  Icon,
  ListSectionHeader,
  InitialTile,
  initialTileTone,
  STATUS_LABEL,
  StatusDot,
  SummaryCard,
  SwipeActions,
  Tag,
  UnreadTitle,
  unreadLabel,
  useListItemInsets,
  type SwipeAction,
} from "../ui/index.ts";
import { replyNoticeAction } from "./card-reply.ts";
import {
  elapsed,
  entryMeta,
  kindLabel,
  offlineEntryMeta,
  tileLetter,
  tileName,
} from "./inbox-view.ts";
import { CARD_REPLY_KEYS, cardKeyLabel, keyGlyph, staleCopy } from "./quick-reply-view.ts";
import { useCardReply } from "./use-card-reply.ts";

// Inbox groups and summary cards (decision 0036): iOS follows IOSInbox and Android follows AndroidInbox design boards.
// Card fields come from the Inbox projection: group name, status dot, title, question / last summary, elapsed time, and entryMeta (cwd basename +
// computer name). Needs you cards expose 1-3 / Enter / Esc reply keys without highlighting any option; tap opens the terminal, long-press peeks terminal tail.
// Left swipe offers only non-destructive actions: Mark read and Remind in 1 hour (Needs you only); screen reader users perform the same via named accessibility actions.
// Row skeleton, section labels, and insets belong to ListSectionHeader / SummaryCard; both platforms share duration formatting.

export interface RowContext {
  service: URL;
  computers: ReadonlyMap<string, { name: string; offline: boolean }>;
  now: number;
  disabled: boolean;
  sidebar: boolean;
  /** Highlighted terminal in the wide-window sidebar (the one currently viewed in the right pane). */
  selected: TerminalReference | undefined;
  connectionToken: (reference: TerminalReference) => symbol | undefined;
  onOpen: (entry: InboxEntry) => void;
  /** Open the terminal directly without verifying the request against core (verifying would block already-handled requests on Stale request). */
  onOpenTerminal: (entry: InboxEntry) => void;
  onMark: (entry: InboxEntry, action: InboxMarkAction) => void;
  /** Long-press a Needs you request: opens Quick reply to view the terminal tail. */
  onQuickReply: (entry: InboxEntry) => void;
  /** Reopen this computer in Spaces when access has been revoked. */
  onShowInSpaces: (entry: InboxEntry) => void;
}

/** Non-destructive mark actions for an entry: unread entries can be marked read; unsnoozed Needs you entries can be snoozed for 1 hour. */
function markActions(entry: InboxEntry, context: RowContext): SwipeAction<InboxMarkAction>[] {
  const actions: SwipeAction<InboxMarkAction>[] = [];
  if (!entry.mark.read)
    actions.push({
      key: "read",
      label: "Mark read",
      icon: "checkmark",
      tone: "neutral",
      onPress: () => context.onMark(entry, "read"),
    });
  if (entry.group === "attention" && entry.mark.snoozedUntil === null)
    actions.push({
      key: "snooze",
      label: "Remind in 1 hour",
      icon: "time-outline",
      tone: "primary",
      onPress: () => context.onMark(entry, "snooze"),
    });
  return actions;
}

function entryTestId(entry: InboxEntry) {
  return `inbox-entry-${entry.reference.environmentId}-${entry.reference.terminalId}`;
}

/** Inline reply feedback: never auto-resends on stale, verification failure, or unconfirmed outcomes; each provides its own next action. */
function ReplyNotice({
  entry,
  context,
  reply,
}: {
  entry: InboxEntry;
  context: RowContext;
  reply: ReturnType<typeof useCardReply>;
}) {
  if (reply.state.kind === "idle" || reply.state.kind === "checking") return null;
  const action = (label: string, onPress: () => void) =>
    replyNoticeAction(context.disabled, { label, onPress });
  if (reply.state.kind === "sent") {
    const next = action("Open terminal", () => context.onOpenTerminal(entry));
    return (
      <Callout
        tone="accent"
        alert
        testID={`${entryTestId(entry)}-sent`}
        {...(next && { action: next })}
      >
        Sent. Waiting for terminal update.
      </Callout>
    );
  }
  if (reply.state.kind === "stale") {
    const next = action("View details", () => context.onQuickReply(entry));
    return (
      <Callout
        tone="warning"
        alert
        testID={`${entryTestId(entry)}-stale`}
        {...(next && { action: next })}
      >
        {`${staleCopy(reply.state.stale, null).title}. Reply was not sent.`}
      </Callout>
    );
  }
  if (reply.state.kind === "failed") {
    return (
      <Callout tone="destructive" alert testID={`${entryTestId(entry)}-failed`}>
        Could not reach this computer. Nothing was sent.
      </Callout>
    );
  }
  if (reply.state.kind === "forbidden") {
    return (
      <Callout tone="destructive" alert testID={`${entryTestId(entry)}-forbidden`}>
        This device can view this terminal but not type into it.
      </Callout>
    );
  }
  if (reply.state.kind === "refused") {
    const next = action("Back to Spaces", () => context.onShowInSpaces(entry));
    return (
      <Callout
        tone="destructive"
        alert
        testID={`${entryTestId(entry)}-refused`}
        {...(next && { action: next })}
      >
        Not sent: access revoked. Return to Spaces and reopen this computer.
      </Callout>
    );
  }
  const next = action("Open terminal", () => context.onOpenTerminal(entry));
  return (
    <Callout
      tone="warning"
      alert
      testID={`${entryTestId(entry)}-unconfirmed`}
      {...(next && { action: next })}
    >
      Could not confirm delivery. Open the terminal to check before retrying.
    </Callout>
  );
}

function isQuickReplyKey(value: string): value is QuickReplyKey {
  return (QUICK_REPLY_KEYS as readonly string[]).includes(value);
}

function rowReplyKeys(entry: InboxEntry): readonly QuickReplyKey[] {
  const permission = entry.permission;
  if (!permission || permission.options.length === 0) return CARD_REPLY_KEYS;
  const keys = permission.options.map((opt) => opt.key).filter(isQuickReplyKey);
  if (keys.length === 0) return CARD_REPLY_KEYS;
  if (permission.escape !== undefined && !keys.includes("esc")) keys.push("esc");
  return keys;
}

function rowAskSummary(entry: InboxEntry): string | null {
  if (entry.permission) {
    return entry.permission.command
      ? `${entry.permission.question} · ${entry.permission.command}`
      : entry.permission.question;
  }
  return entry.message;
}

function EntryRow({
  entry,
  helpers,
  context,
}: {
  entry: InboxEntry;
  helpers: number;
  context: RowContext;
}) {
  const computer = context.computers.get(entry.reference.environmentId);
  const offline = computer?.offline === true;
  const unread = !offline && !entry.mark.read;
  const kind = offline ? undefined : kindLabel(entry);
  const ask = !offline && entry.group === "attention" ? rowAskSummary(entry) : null;
  const meta = offline
    ? offlineEntryMeta(entry, helpers, computer?.name, STATUS_LABEL[entry.group])
    : entryMeta(entry, helpers, computer);
  const time = offline ? "" : elapsed(entry.since, context.now);
  const selected =
    context.selected !== undefined && sameTerminalReference(context.selected, entry.reference);
  const actions = offline || context.disabled ? [] : markActions(entry, context);
  const canReply =
    entry.state === "needs_you" && entry.request !== null && !offline && !context.disabled;
  const reply = useCardReply(context.service, entry, {
    connectionToken: () => context.connectionToken(entry.reference),
  });
  const a11yActions = [
    ...(canReply ? [{ name: "reply", label: "Quick reply" }] : []),
    ...actions.map(({ key, label }) => ({ name: key, label })),
  ];
  return (
    <SwipeActions
      actions={actions}
      testID={`${entryTestId(entry)}-swipe`}
      {...(context.sidebar && { surface: "sidebar" })}
    >
      <SummaryCard
        attention={!offline && entry.group === "attention"}
        leading={
          <View style={offline && styles.dimmed}>
            <InitialTile letter={tileLetter(entry)} tone={initialTileTone(tileName(entry))} />
          </View>
        }
        title={
          <UnreadTitle unread={unread} numberOfLines={1} className="min-w-0 flex-1 text-title">
            {entry.title}
          </UnreadTitle>
        }
        status={
          offline ? null : <StatusDot status={entry.group} pingKey={pingKey(entry.reference)} />
        }
        time={time}
        request={ask}
        tag={
          kind ? <Tag tone={entry.state === "error" ? "destructive" : "warning"}>{kind}</Tag> : null
        }
        meta={meta}
        selected={selected}
        {...(context.sidebar && { variant: "sidebar" })}
        disabled={context.disabled || offline}
        testID={entryTestId(entry)}
        accessibilityLabel={[
          entry.title,
          unreadLabel(unread),
          entry.mark.muted ? "Muted" : "",
          offline ? "Offline" : STATUS_LABEL[entry.group],
          kind ?? "",
          time,
          ask ?? "",
          meta,
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityState={{
          disabled: context.disabled || offline,
          selected,
        }}
        accessibilityActions={a11yActions}
        onAccessibilityAction={({ nativeEvent }) =>
          canReply && nativeEvent.actionName === "reply"
            ? context.onQuickReply(entry)
            : actions.find(({ key }) => key === nativeEvent.actionName)?.onPress()
        }
        onPress={() => context.onOpen(entry)}
        {...(canReply && { onLongPress: () => context.onQuickReply(entry) })}
        {...(canReply && {
          replyKeys: rowReplyKeys(entry).map((key) => ({
            glyph: keyGlyph(key),
            label: cardKeyLabel(key),
            testID: `${entryTestId(entry)}-key-${key}`,
            wide: key === "esc",
            disabled: reply.sending !== undefined,
            busy: reply.sending === key,
            onPress: () => reply.reply(key),
          })),
          replyKeysTestID: `${entryTestId(entry)}-keys`,
          footer: <ReplyNotice entry={entry} context={context} reply={reply} />,
        })}
      />
    </SwipeActions>
  );
}

/** Helper attached under a parent entry: indented row with status dot, title, and elapsed time. */
function HelperRow({ entry, context }: { entry: InboxEntry; context: RowContext }) {
  const colors = useThemeColors();
  const insets = useListItemInsets();
  const offline = context.computers.get(entry.reference.environmentId)?.offline === true;
  const unread = !offline && !entry.mark.read;
  return (
    <Pressable
      testID={entryTestId(entry)}
      accessibilityRole="button"
      accessibilityLabel={[
        "helper " + entry.title,
        unreadLabel(unread),
        STATUS_LABEL[entry.group],
        offline ? "Offline" : "",
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{ disabled: context.disabled || offline }}
      disabled={context.disabled || offline}
      onPress={() => context.onOpen(entry)}
      style={[styles.helper, { marginLeft: insets.nested, borderLeftColor: colors.line }]}
    >
      {!offline && <StatusDot status={entry.group} size="sm" pingKey={pingKey(entry.reference)} />}
      <UnreadTitle unread={unread} numberOfLines={1} className="min-w-0 flex-1 text-body">
        {entry.title}
      </UnreadTitle>
      <Text className="shrink text-label text-fg-subtle">
        {offline ? STATUS_LABEL[entry.group] : elapsed(entry.since, context.now)}
      </Text>
    </Pressable>
  );
}

/** List key for an entry: resets inline reply and notices whenever the turn or blocked request changes. */
/** Terminal identity for the In progress ping memory: rows remounting with an unchanged status do not replay it. */
function pingKey({ environmentId, coreId, terminalId: address }: TerminalReference): string {
  return JSON.stringify([environmentId, coreId, address]);
}

function entryKey(entry: InboxEntry): string {
  return `${JSON.stringify(entry.reference)}:${entry.turn}:${entry.request?.blockedAt ?? ""}`;
}

export function GroupSection({
  section,
  label = STATUS_LABEL[section.group],
  testID = `inbox-group-${section.group}`,
  context,
  initiallyOpen = true,
  beforeRows,
  extraCount = 0,
}: {
  section: InboxSection;
  /** Section label; the snoozed group is named separately rather than grouped by agent state. */
  label?: string;
  testID?: string;
  context: RowContext;
  initiallyOpen?: boolean;
  /** Account-level Space items rendered above terminal rows in Needs you / Done (decision 0105). */
  beforeRows?: ReactNode;
  extraCount?: number;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const colors = useThemeColors();
  const totalCount = section.rows.length + extraCount;
  return (
    <View testID={testID}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={totalCount === 1 ? `${label}, 1 item` : `${label}, ${totalCount} items`}
        accessibilityState={{ expanded: open }}
        className="flex-row items-center justify-between pr-5"
        onPress={() => setOpen(!open)}
      >
        <ListSectionHeader label={label} count={totalCount} />
        <Icon
          accessible={false}
          name={open ? "chevron-down" : "chevron-forward"}
          size={12}
          color={colors.fgMuted}
        />
      </Pressable>
      {open && (
        <>
          {beforeRows}
          {section.rows.length > 0 && <InboxRows rows={section.rows} context={context} />}
        </>
      )}
    </View>
  );
}

export function InboxRows({ rows, context }: { rows: InboxSection["rows"]; context: RowContext }) {
  return (
    <View>
      {rows.map(({ entry, helpers }) => (
        <View key={entryKey(entry)}>
          <EntryRow entry={entry} helpers={helpers.length} context={context} />
          {helpers.map((helper) => (
            <HelperRow key={entryKey(helper)} entry={helper} context={context} />
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  dimmed: { opacity: 0.55 },
  helper: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 14,
    paddingRight: 16,
    borderLeftWidth: 1,
  },
});
