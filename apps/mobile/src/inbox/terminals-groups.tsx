// The groups of the first page of the iPhone (board PhoneTerminals): quiet headings, and only `Idle` and `Later` fold.
import type {
  InboxGroup,
  OperationApproval,
  OperationApprovalDecision,
} from "@sigo/terminals/contract";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { compactElapsed } from "../account/pane-geometry.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, PersonMark } from "../ui/index.ts";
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

const GROUPS: readonly InboxGroup[] = ["attention", "done", "active", "idle"];

export function TerminalsGroups({
  view,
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
  return (
    <>
      {GROUPS.map((group) => {
        const rows = view.sections.find((section) => section.group === group)?.rows ?? [];
        const extra =
          group === "attention"
            ? approvals.length + people.length + (workspaceWaiting?.count ?? 0)
            : group === "done"
              ? notifications.length
              : 0;
        if (rows.length + extra === 0) return null;
        return (
          <Group
            key={group}
            name={GROUP_WORDS[group]}
            count={rows.length + extra}
            folds={group === "idle"}
            testID={`terminals-group-${group}`}
          >
            {group === "attention" && (
              <>
                {approvals.length > 0 && (
                  <View className="gap-2 px-[20px] py-[10px]">
                    {approvals.map((approval) => (
                      <OperationApprovalCard
                        key={approval.id}
                        approval={approval}
                        onDecision={(decision) => onApprovalDecision(approval, decision)}
                      />
                    ))}
                  </View>
                )}
                {workspaceWaiting && handlers?.onOpenTask && (
                  <WorkspaceWaitingRows
                    waiting={workspaceWaiting}
                    service={context.service}
                    now={handlers.now}
                    onOpen={handlers.onOpenTask}
                  />
                )}
                {people.map((item) => (
                  <PersonRow
                    key={item.id}
                    item={item}
                    now={context.now}
                    onPress={() => onPerson(item)}
                  />
                ))}
              </>
            )}
            {group === "done" &&
              handlers &&
              notifications.map((notification) => (
                <NotificationRow
                  key={notification.id}
                  notification={notification}
                  handlers={handlers}
                  now={context.now}
                />
              ))}
            {rows.map((row) => (
              <AgentRow key={entryKey(row.entry)} row={row} context={context} />
            ))}
          </Group>
        );
      })}
      {shells.length > 0 && (
        <Group name="Other terminals" count={shells.length} testID="terminals-group-other">
          {shells.map((shell) => (
            <ShellRow key={JSON.stringify(shell.reference)} shell={shell} context={context} />
          ))}
        </Group>
      )}
      {view.later.length > 0 && (
        <Group name="Later" count={view.later.length} folds testID="terminals-group-later">
          {view.later.map((row) => (
            <AgentRow key={entryKey(row.entry)} row={row} context={context} />
          ))}
        </Group>
      )}
    </>
  );
}

/** A group that folds starts closed, and its whole heading is the button. */
function Group({
  name,
  count,
  folds = false,
  testID,
  children,
}: {
  readonly name: string;
  readonly count: number;
  readonly folds?: boolean;
  readonly testID: string;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(!folds);
  const colors = useThemeColors();
  const words = (
    <View className="flex-row gap-[6px]">
      <Text className="text-body text-fg-muted">{name}</Text>
      <Text className="text-body tabular-nums text-fg-muted">{count}</Text>
    </View>
  );
  return (
    <View testID={testID}>
      {folds ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name}, ${count}`}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          className="flex-row items-center justify-between px-[20px] pb-[2px] pt-[14px] active:opacity-60"
          hitSlop={{ bottom: open ? 0 : 10 }}
        >
          {words}
          <Icon
            accessible={false}
            name={open ? "chevron-down" : "chevron-forward"}
            size={16}
            color={colors.fgMuted}
          />
        </Pressable>
      ) : (
        <View
          accessible
          accessibilityRole="header"
          accessibilityLabel={`${name}, ${count}`}
          className="px-[20px] pb-[2px] pt-[14px]"
        >
          {words}
        </View>
      )}
      {open && children}
    </View>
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
