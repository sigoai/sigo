import type { OperationApproval, OperationApprovalDecision } from "@sigo/terminals/contract";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { Text, View } from "react-native";

import { Inset } from "../ui/index.ts";
import { OperationApprovalCard } from "../ui/patterns/request-card/OperationApprovalCard.tsx";
import type { TaskMentions } from "../workspaces/task-mentions.ts";
import { GroupSection, InboxRows, type RowContext } from "./inbox-rows.tsx";
import type { AccountInboxView } from "./inbox-view.ts";
import {
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouCards,
  WorkspaceMentionRows,
  type WorkspaceInboxHandlers,
} from "./inbox-workspace-rows.tsx";

const EMPTY_APPROVALS: readonly OperationApproval[] = [];
const EMPTY_WORKSPACE_ITEMS: readonly WorkspaceInboxItem[] = [];
const EMPTY_WORKSPACE_NOTIFICATIONS: readonly AccountNotification[] = [];

export function InboxSections({
  view,
  context,
  approvals = EMPTY_APPROVALS,
  onApprovalDecision,
  workspaceItems = EMPTY_WORKSPACE_ITEMS,
  workspaceNotifications = EMPTY_WORKSPACE_NOTIFICATIONS,
  workspaceHandlers,
  workspaceMentions,
}: {
  view: AccountInboxView;
  context: RowContext;
  approvals?: readonly OperationApproval[];
  onApprovalDecision?: (
    approval: OperationApproval,
    decision: OperationApprovalDecision,
  ) => Promise<OperationApproval>;
  workspaceItems?: readonly WorkspaceInboxItem[] | undefined;
  workspaceNotifications?: readonly AccountNotification[] | undefined;
  workspaceMentions?: TaskMentions | undefined;
  workspaceHandlers?: WorkspaceInboxHandlers | undefined;
}) {
  const later = view.snoozed.length
    ? {
        group: "attention" as const,
        rows: view.snoozed.map((entry) => ({ entry, helpers: [] })),
      }
    : undefined;

  return (
    <>
      <View>
        {view.sections.map((section) => {
          const isAttention = section.group === "attention";
          const isDone = section.group === "done";
          const extraCount = isAttention
            ? workspaceItems.length + approvals.length + (workspaceMentions?.count ?? 0)
            : isDone
              ? workspaceNotifications.length
              : 0;
          if (section.rows.length === 0 && extraCount === 0) return null;
          const beforeRows = isAttention ? (
            <>
              {approvals.length > 0 && (
                <Inset className="gap-2">
                  {approvals.map((approval) => (
                    <OperationApprovalCard
                      key={approval.id}
                      approval={approval}
                      onDecision={
                        onApprovalDecision && ((decision) => onApprovalDecision(approval, decision))
                      }
                    />
                  ))}
                </Inset>
              )}
              {workspaceMentions && workspaceHandlers?.onOpenTask && (
                <WorkspaceMentionRows
                  waiting={workspaceMentions}
                  service={context.service}
                  now={workspaceHandlers.now}
                  onOpen={workspaceHandlers.onOpenTask}
                />
              )}
              {workspaceItems.length > 0 && workspaceHandlers && (
                <WorkspaceInboxNeedsYouCards items={workspaceItems} handlers={workspaceHandlers} />
              )}
            </>
          ) : isDone && workspaceNotifications.length > 0 && workspaceHandlers ? (
            <WorkspaceInboxDoneRows
              notifications={workspaceNotifications}
              handlers={workspaceHandlers}
            />
          ) : undefined;
          return (
            <GroupSection
              key={section.group}
              section={section}
              context={context}
              beforeRows={beforeRows}
              extraCount={extraCount}
            />
          );
        })}
        {later && (
          <GroupSection
            section={later}
            label="Snoozed"
            testID="inbox-group-snoozed"
            context={context}
            initiallyOpen={false}
          />
        )}
      </View>
      {view.offline.map(({ computer, rows, snoozed }) => (
        <View key={computer.id} testID={`inbox-offline-group-${computer.id}`}>
          <Inset className="pb-1 pt-3.5">
            <Text accessibilityRole="header" className="text-body font-semibold text-fg-muted">
              {`${computer.name} · last known state`}
            </Text>
          </Inset>
          <InboxRows rows={rows} context={context} />
          {snoozed.length > 0 && (
            <GroupSection
              section={{ group: "attention", rows: snoozed }}
              label="Snoozed (last known)"
              testID={`inbox-offline-snoozed-${computer.id}`}
              context={context}
            />
          )}
          <Inset>
            <Text className="text-label text-fg-subtle">
              Open the terminal and take action once reconnected.
            </Text>
          </Inset>
        </View>
      ))}
    </>
  );
}
