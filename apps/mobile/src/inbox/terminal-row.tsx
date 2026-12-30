// The rows of the first page of the iPhone (board PhoneTerminals): one line with who works, the name, the Space, and one
// word or time at the right (decision 0250).
import { loanLabel } from "@sigo/commands/lending";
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
import type { TerminalPlace } from "../terminal-link.ts";
import { AgentMark, SpaceMark, StateMark, SwipeActions, type SwipeAction } from "../ui/index.ts";
import { entryTestId } from "./inbox-view.ts";
import { rowSpeaker, type Reach, type SpaceOf, type TerminalSpace } from "./terminals-view.ts";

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
  /** A tap on another row is being checked with its computer. */
  readonly busy: boolean;
  readonly reachOf: (environmentId: string) => Reach;
  /** The phone itself has no connection. */
  readonly still: boolean;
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
  /** Muted words after the name, where the name alone says too little. */
  readonly line?: string | undefined;
  /** Bold: it needs the person, or its result was not read (decision 0252). */
  readonly strong?: boolean;
  /** Muted: an agent at rest, or a terminal without one. */
  readonly rest?: boolean;
  /** It waits for the person: a red dot on the mark. */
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
  strong = false,
  rest = false,
  needs = false,
  away = false,
  disabled = false,
  open = false,
  space,
  right,
  ...pressable
}: RowShapeProps) {
  // From the first accessibility size of iOS on, one line has no room for a name and what follows it.
  const large = useWindowDimensions().fontScale > 1.5;
  const after = (space || line) && (
    <View
      className={`flex-row items-center gap-[4px] ${large ? "" : space ? "max-w-[118px] shrink-0" : "min-w-0 flex-1"}`}
    >
      {space && <SpaceMark index={space.index} quiet={away} />}
      <Text numberOfLines={large ? 3 : 1} className="shrink text-label text-fg-muted">
        {space ? space.name : line}
      </Text>
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: open }}
      disabled={disabled}
      className={`flex-row items-center gap-[14px] py-[11px] ${open ? "mx-[8px] rounded-[16px] bg-fill-selected px-[12px]" : "bg-surface-canvas px-[20px] active:bg-fill-regular"}`}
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
      <View className={`min-w-0 flex-1 ${large ? "gap-[2px]" : "flex-row items-center gap-[8px]"}`}>
        <Text
          numberOfLines={large ? 2 : 1}
          className={`text-callout ${!large && line && !space ? "max-w-[62%] shrink-0" : "shrink"} ${strong ? "font-semibold" : "font-normal"} ${away || rest ? "text-fg-muted" : "text-fg"}`}
        >
          {name}
        </Text>
        {after}
      </View>
      {typeof right === "string" ? (
        <Text className="shrink-0 text-label tabular-nums text-fg-muted">{right}</Text>
      ) : (
        right
      )}
    </Pressable>
  );
}

function isOpen({ selected }: TerminalRowContext, reference: TerminalReference): boolean {
  return selected !== undefined && sameTerminalReference(selected, reference);
}

/** Also while its computer has not answered yet: its page says that it connects. */
function opens({ busy, still }: TerminalRowContext, reach: Reach): boolean {
  return !busy && !still && reach !== "away";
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
  const live = !context.busy && reach === "live";
  const waits = speaker.group === "attention";
  const works = entry.group === "active" && !waits;
  const time = compactElapsed(speaker.since, context.now);
  // The Bot that looks after it says more than its Space.
  const line = entry.loan ? loanLabel(entry.loan) : undefined;
  const space = context.inSpace || line ? undefined : context.spaceOf(entry);
  const canReply = live && speaker.state === "needs_you" && speaker.request !== null;
  const actions = live ? swipeActions(speaker, context.onMark) : [];
  const hold = canReply ? () => context.onQuickReply(speaker) : () => context.onMenu(entry);
  return (
    <SwipeActions actions={actions} testID={`${entryTestId(entry)}-swipe`}>
      <RowShape
        testID={entryTestId(entry)}
        mark={<AgentMark agent={entry.agent} quiet={away} size={26} />}
        name={entry.title}
        line={line}
        strong={!away && (waits || (entry.group === "done" && !entry.mark.read))}
        rest={entry.group === "idle"}
        needs={waits && !away}
        away={away}
        disabled={!opens(context, reach)}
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
        {...(live && {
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
      rest
      away={away}
      disabled={!opens(context, reach)}
      open={isOpen(context, reference)}
      right={away ? "Offline" : undefined}
      accessibilityLabel={[name, away && "offline", line].filter(Boolean).join(", ")}
      onPress={() => context.onOpenShell(shell)}
    />
  );
}
