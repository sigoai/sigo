import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { Text, View } from "react-native";

import { Inset } from "../ui/index.ts";
import { GroupSection, InboxRows, type RowContext } from "./inbox-rows.tsx";
import {
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouCards,
  type WorkspaceInboxHandlers,
} from "./inbox-space-rows.tsx";
import type { AccountInboxView } from "./inbox-view.ts";

const EMPTY_SPACE_ITEMS: readonly WorkspaceInboxItem[] = [];
const EMPTY_SPACE_NOTIFICATIONS: readonly AccountNotification[] = [];

export function InboxSections({
  view,
  context,
  spaceItems = EMPTY_SPACE_ITEMS,
  spaceNotifications = EMPTY_SPACE_NOTIFICATIONS,
  spaceHandlers,
}: {
  view: AccountInboxView;
  context: RowContext;
  spaceItems?: readonly WorkspaceInboxItem[] | undefined;
  spaceNotifications?: readonly AccountNotification[] | undefined;
  spaceHandlers?: WorkspaceInboxHandlers | undefined;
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
            ? spaceItems.length
            : isDone
              ? spaceNotifications.length
              : 0;
          if (section.rows.length === 0 && extraCount === 0) return null;
          const beforeRows =
            isAttention && spaceItems.length > 0 && spaceHandlers ? (
              <WorkspaceInboxNeedsYouCards items={spaceItems} handlers={spaceHandlers} />
            ) : isDone && spaceNotifications.length > 0 && spaceHandlers ? (
              <WorkspaceInboxDoneRows notifications={spaceNotifications} handlers={spaceHandlers} />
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
