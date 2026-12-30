// The rows of the first page of the iPhone (board PhoneTerminals): who works, the name, the Space, one word or time at
// the right, and the newest sentence under it.
import { useChat } from "@sigo/conversations/headless";
import {
  sameTerminalReference,
  type InboxEntry,
  type InboxMarkAction,
  type InboxRow,
  type TerminalReference,
} from "@sigo/terminals/contract";
import type { ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View, type PressableProps } from "react-native";

import { compactElapsed } from "../account/pane-geometry.ts";
import { chatClientFor } from "../chat-client.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { AgentMark, SpaceMark, StateMark, SwipeActions, type SwipeAction } from "../ui/index.ts";
import { entryTestId } from "./inbox-view.ts";
import { newestSentence } from "./newest-sentence.ts";
import { rowSpeaker, type Reach, type SpaceOf, type TerminalSpace } from "./terminals-view.ts";

/** Enough to reach the agent's last words behind the tool calls after them. */
const NEWEST_ROWS = 4;

/** A terminal without an agent. */
export interface ShellItem {
  readonly reference: TerminalReference;
  readonly name: string;
  /** Its folder, or its computer. */
  readonly line: string;
  readonly place?: TerminalPlace | undefined;
}

export interface TerminalRowContext {
  readonly service: URL;
  readonly now: number;
  /** The list is on the screen: only then the chats of its agents are followed. */
  readonly live: boolean;
  /** A tap on another row is being checked with its computer. */
  readonly busy: boolean;
  readonly reachOf: (environmentId: string) => Reach;
  readonly spaceOf: SpaceOf;
  /** One Space is chosen, so its rows leave its name out. */
  readonly inSpace: boolean;
  /** The terminal that is open beside the list, on a wide screen. */
  readonly selected: TerminalReference | undefined;
  readonly onOpen: (entry: InboxEntry) => void;
  readonly onOpenShell: (shell: ShellItem) => void;
  readonly onMark: (entry: InboxEntry, action: InboxMarkAction) => void;
  readonly onQuickReply: (entry: InboxEntry) => void;
  readonly onMenu: (entry: InboxEntry) => void;
}

interface RowShapeProps extends Pick<
  PressableProps,
  | "testID"
  | "accessibilityLabel"
  | "accessibilityActions"
  | "onAccessibilityAction"
  | "onPress"
  | "onLongPress"
> {
  readonly mark: ReactNode;
  readonly name: string;
  readonly line: string;
  /** Lighter: an agent at rest, or a terminal without one. */
  readonly light?: boolean;
  /** It waits for the person: a red dot on the mark, and its sentence is not muted. */
  readonly needs?: boolean;
  /** Its computer cannot be reached. */
  readonly away?: boolean;
  /** It is open beside the list. */
  readonly open?: boolean;
  readonly disabled?: boolean;
  readonly space?: TerminalSpace | undefined;
  /** A short time or one word at the right. */
  readonly right?: ReactNode;
}

export function RowShape({
  mark,
  name,
  line,
  light = false,
  needs = false,
  away = false,
  disabled = false,
  open = false,
  space,
  right,
  ...pressable
}: RowShapeProps) {
  // From the first accessibility size of iOS on, one line has no room for a name and a Space beside each other.
  const large = useWindowDimensions().fontScale > 1.5;
  const where = space && (
    <View className={`${large ? "" : "max-w-[118px] shrink-0"} flex-row items-center gap-[4px]`}>
      <SpaceMark index={space.index} quiet={away} />
      <Text numberOfLines={1} className="shrink text-body text-fg-muted">
        {space.name}
      </Text>
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: open }}
      disabled={disabled}
      className={`flex-row items-start gap-[14px] py-[10px] ${open ? "mx-[8px] rounded-[16px] bg-fill-selected px-[12px]" : "bg-surface-canvas px-[20px] active:bg-fill-regular"}`}
      {...pressable}
    >
      <View className="h-[26px] w-[26px]">
        {mark}
        {needs && (
          <View
            accessible={false}
            testID="row-needs-you"
            className="absolute right-[-6px] top-[-5px] h-[15px] w-[15px] rounded-full border-[2px] border-surface-canvas bg-status-attention"
          />
        )}
      </View>
      <View className="min-w-0 flex-1">
        <View className={`flex-row gap-[8px] ${large ? "items-start" : "items-center"}`}>
          <Text
            numberOfLines={large ? 2 : 1}
            className={`shrink text-title ${light ? "font-medium" : "font-semibold"} ${away ? "text-fg-muted" : "text-fg"}`}
          >
            {name}
          </Text>
          {!large && where}
          <View className="ml-auto shrink-0">
            {typeof right === "string" ? (
              <Text className="text-body tabular-nums text-fg-muted">{right}</Text>
            ) : (
              right
            )}
          </View>
        </View>
        {large && where}
        <Text
          numberOfLines={large ? 5 : 1}
          className={`mt-[2px] text-body ${needs ? "text-fg" : "text-fg-muted"}`}
        >
          {/* Without words the line stays, so all rows are equally high. */}
          {line || "\u00a0"}
        </Text>
      </View>
    </Pressable>
  );
}

function isOpen({ selected }: TerminalRowContext, reference: TerminalReference): boolean {
  return selected !== undefined && sameTerminalReference(selected, reference);
}

/** Harmless actions only: a swipe never answers (rule A9). */
function swipeActions(
  entry: InboxEntry,
  onMark: TerminalRowContext["onMark"],
): SwipeAction<InboxMarkAction>[] {
  return [
    ...(entry.mark.read
      ? []
      : [
          {
            key: "read" as const,
            label: "Mark as read",
            tone: "strong" as const,
            onPress: () => onMark(entry, "read"),
          },
        ]),
    ...(entry.group === "attention" && entry.mark.snoozedUntil === null
      ? [
          {
            key: "snooze" as const,
            label: "Later",
            tone: "neutral" as const,
            onPress: () => onMark(entry, "snooze"),
          },
        ]
      : []),
  ];
}

export function AgentRow({
  row,
  context,
}: {
  readonly row: InboxRow;
  readonly context: TerminalRowContext;
}) {
  const { entry } = row;
  const speaker = rowSpeaker(row);
  const reach = context.reachOf(entry.reference.environmentId);
  const away = reach === "away";
  const disabled = context.busy || reach !== "live";
  const waits = speaker.group === "attention";
  const works = entry.group === "active" && !waits;
  // shortcut: one chat stream for each row on the page, and a connection carries 128 of them; let the Inbox send the
  // newest sentence when people have more agents than that.
  const follows = context.live && reach === "live" && !waits && !entry.loan;
  const chat = follows
    ? chatClientFor(relayConnectionFor(context.service, entry.reference.environmentId)).terminal(
        entry.reference,
      )
    : undefined;
  const { state } = useChat(chat, follows ? NEWEST_ROWS : undefined);
  const line = newestSentence(speaker, state);
  const time = compactElapsed(speaker.since, context.now);
  const space = context.inSpace ? undefined : context.spaceOf(entry);
  const canReply = !disabled && speaker.state === "needs_you" && speaker.request !== null;
  const actions = disabled ? [] : swipeActions(speaker, context.onMark);
  const hold = canReply ? () => context.onQuickReply(speaker) : () => context.onMenu(entry);
  return (
    <SwipeActions actions={actions} testID={`${entryTestId(entry)}-swipe`}>
      <RowShape
        testID={entryTestId(entry)}
        mark={<AgentMark agent={entry.agent} quiet={away} size={26} />}
        name={entry.title}
        line={line}
        light={entry.group === "idle"}
        needs={waits && !away}
        away={away}
        disabled={disabled}
        open={isOpen(context, entry.reference)}
        space={space}
        right={away ? "Offline" : works ? reach === "live" && <StateMark state="working" /> : time}
        accessibilityLabel={[
          entry.title,
          away ? "offline" : waits ? "needs you" : works ? "working" : "",
          space?.name,
          line,
          !works && !away && time ? `${time} ago` : "",
        ]
          .filter(Boolean)
          .join(", ")}
        {...(!disabled && {
          accessibilityActions: [
            { name: "hold", label: canReply ? "Quick reply" : "More actions" },
            ...actions.map(({ key, label }) => ({ name: key, label })),
          ],
          onAccessibilityAction: ({ nativeEvent }) =>
            nativeEvent.actionName === "hold"
              ? hold()
              : actions.find(({ key }) => key === nativeEvent.actionName)?.onPress(),
          onLongPress: hold,
        })}
        onPress={() => context.onOpen(speaker)}
      />
    </SwipeActions>
  );
}

export function ShellRow({
  shell,
  context,
}: {
  readonly shell: ShellItem;
  readonly context: TerminalRowContext;
}) {
  const { reference, name, line } = shell;
  const reach = context.reachOf(reference.environmentId);
  const away = reach === "away";
  return (
    <RowShape
      testID={`terminal-row-${reference.terminalId}`}
      mark={<AgentMark agent={null} quiet={away} size={26} />}
      name={name}
      line={line}
      light
      away={away}
      disabled={context.busy || reach !== "live"}
      open={isOpen(context, reference)}
      right={away ? "Offline" : undefined}
      accessibilityLabel={[name, away && "offline", line].filter(Boolean).join(", ")}
      onPress={() => context.onOpenShell(shell)}
    />
  );
}
