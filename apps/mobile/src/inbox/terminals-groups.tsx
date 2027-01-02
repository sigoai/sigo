// The groups of the first page of the iPhone (board PhoneTerminals): quiet headings, and only `Idle` and `Later` fold. They
// are one list, in which a row slides to its new group (decision 0279).
import type {
  InboxGroup,
  InboxRow,
  OperationApproval,
  OperationApprovalDecision,
} from "@sigo/terminals/contract";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { useState, type ReactElement } from "react";
import { Pressable, Text, View } from "react-native";

import { compactElapsed } from "../account/pane-geometry.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, PersonMark } from "../ui/index.ts";
import { SlidingRows } from "../ui/infra/sliding-rows/SlidingRows.tsx";
import { OperationApprovalCard } from "../ui/patterns/request-card/OperationApprovalCard.tsx";
import type { TaskWaiting } from "../workspaces/task-waiting.ts";
import { entryKey } from "./inbox-view.ts";
import {
  workspaceNotificationSummary,
  WorkspaceWaitingRows,
  type WorkspaceInboxHandlers,
} from "./inbox-workspace-rows.tsx";
import { notificationName, personAsk } from "./person-ask.ts";
import {
  AgentRow,
  RowShape,
  ShellRow,
  type ShellItem,
  type TerminalRowContext,
} from "./terminal-row.tsx";
import { GROUP_WORDS, type TerminalsView } from "./terminals-view.ts";

export function TerminalsGroups({
  view,
  place,
  context,
  approvals,
  onApprovalDecision,
  people,
  workspaceWaiting,
  onPerson,
  notifications,
  handlers,
  shells,
}: {
  readonly view: TerminalsView;
  /** What the page shows, all or one Space. Its rows are there at once; only later changes slide. */
  readonly place: string;
  readonly context: TerminalRowContext;
  readonly approvals: readonly OperationApproval[];
  readonly onApprovalDecision: (
    approval: OperationApproval,
    decision: OperationApprovalDecision,
  ) => Promise<OperationApproval>;
  readonly people: readonly WorkspaceInboxItem[];
  readonly workspaceWaiting: TaskWaiting | undefined;
  readonly onPerson: (item: WorkspaceInboxItem) => void;
  readonly notifications: readonly AccountNotification[];
  readonly handlers: WorkspaceInboxHandlers | undefined;
  readonly shells: readonly ShellItem[];
}) {
  /** The groups that fold and were opened. */
  const [turned, setTurned] = useState<readonly string[]>([]);

  /** The heading of a group and its rows, next to those of the other groups, so that a row can slide to another one. */
  function group(
    { id, name, count, folds = false }: Omit<HeadingProps, "open" | "onToggle">,
    rows: readonly (ReactElement | false | undefined)[],
  ): readonly (ReactElement | false | undefined)[] {
    if (count === 0) return [];
    const open = !folds || turned.includes(id);
    return [
      <Heading
        key={`group-${id}`}
        {...{ id, name, count, folds, open }}
        onToggle={() =>
          setTurned(turned.includes(id) ? turned.filter((one) => one !== id) : [...turned, id])
        }
      />,
      ...(open ? rows : []),
    ];
  }

  const rowsOf = (wanted: InboxGroup) =>
    view.sections.find((section) => section.group === wanted)?.rows ?? [];
  const agents = (rows: readonly InboxRow[]) =>
    rows.map((row) => <AgentRow key={entryKey(row.entry)} row={row} context={context} />);
  const [attention, done, active, idle] = [
    rowsOf("attention"),
    rowsOf("done"),
    rowsOf("active"),
    rowsOf("idle"),
  ];
  const asked = approvals.length + people.length + (workspaceWaiting?.count ?? 0);

  const list = [
    ...group(words("attention", attention.length + asked), [
      approvals.length > 0 && (
        <View key="approvals" className="gap-2 px-[20px] py-[10px]">
          {approvals.map((approval) => (
            <OperationApprovalCard
              key={approval.id}
              approval={approval}
              onDecision={(decision) => onApprovalDecision(approval, decision)}
            />
          ))}
        </View>
      ),
      workspaceWaiting && handlers?.onOpenTask && (
        <WorkspaceWaitingRows
          key="workspaces"
          waiting={workspaceWaiting}
          service={context.service}
          now={handlers.now}
          onOpen={handlers.onOpenTask}
        />
      ),
      ...people.map((item) => (
        <PersonRow key={item.id} item={item} now={context.now} onPress={() => onPerson(item)} />
      )),
      ...agents(attention),
    ]),
    ...group(words("done", done.length + notifications.length), [
      ...(handlers
        ? notifications.map((notification) => (
            <NotificationRow
              key={notification.id}
              notification={notification}
              handlers={handlers}
              now={context.now}
            />
          ))
        : []),
      ...agents(done),
    ]),
    ...group(words("active", active.length), agents(active)),
    ...group({ ...words("idle", idle.length), folds: true }, agents(idle)),
    ...group(
      { id: "other", name: "Other terminals", count: shells.length },
      shells.map((shell) => (
        <ShellRow key={JSON.stringify(shell.reference)} shell={shell} context={context} />
      )),
    ),
    ...group(
      { id: "later", name: "Later", count: view.later.length, folds: true },
      agents(view.later),
    ),
  ];
  return <SlidingRows key={place}>{list}</SlidingRows>;
}

const words = (id: InboxGroup, count: number) => ({ id, name: GROUP_WORDS[id], count });

interface HeadingProps {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  /** It starts closed, and the whole heading is the button. */
  readonly folds?: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
}

function Heading({ id, name, count, folds, open, onToggle }: HeadingProps) {
  const colors = useThemeColors();
  const title = (
    <View className="flex-row gap-[6px]">
      <Text className="text-body text-fg-muted">{name}</Text>
      <Text className="text-body tabular-nums text-fg-muted">{count}</Text>
    </View>
  );
  if (!folds)
    return (
      <View
        testID={`terminals-group-${id}`}
        accessible
        accessibilityRole="header"
        accessibilityLabel={`${name}, ${count}`}
        className="px-[20px] pb-[2px] pt-[14px]"
      >
        {title}
      </View>
    );
  return (
    <Pressable
      testID={`terminals-group-${id}`}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${count}`}
      accessibilityState={{ expanded: open }}
      onPress={onToggle}
      className="flex-row items-center justify-between px-[20px] pb-[2px] pt-[14px] active:opacity-60"
      hitSlop={{ bottom: open ? 0 : 10 }}
    >
      {title}
      <Icon
        accessible={false}
        name={open ? "chevron-down" : "chevron-forward"}
        size={16}
        color={colors.fgMuted}
      />
    </Pressable>
  );
}

function PersonRow({
  item,
  now,
  onPress,
}: {
  readonly item: WorkspaceInboxItem;
  readonly now: number;
  readonly onPress: () => void;
}) {
  const { name, question } = personAsk(item);
  const time = compactElapsed(item.createdAt, now);
  return (
    <RowShape
      testID={`terminals-person-${item.id}`}
      mark={<PersonMark name={name} />}
      name={name}
      line={question}
      needs
      strong
      right={time}
      accessibilityLabel={[name, "needs you", question, time && `${time} ago`]
        .filter(Boolean)
        .join(", ")}
      onPress={onPress}
    />
  );
}

function NotificationRow({
  notification,
  handlers,
  now,
}: {
  readonly notification: AccountNotification;
  readonly handlers: WorkspaceInboxHandlers;
  readonly now: number;
}) {
  const name = notificationName(notification);
  const line = workspaceNotificationSummary(notification);
  const time = compactElapsed(notification.createdAt, now);
  return (
    <RowShape
      testID={`terminals-notification-${notification.id}`}
      mark={<PersonMark name={name} />}
      name={name}
      line={line}
      strong
      right={time}
      accessibilityLabel={[name, line, time && `${time} ago`].filter(Boolean).join(", ")}
      onPress={() => {
        handlers.onMarkNotificationRead(notification);
        if (notification.kind === "removed_from_workspace")
          handlers.onOpenRemoved(notification.workspace.name);
      }}
    />
  );
}
