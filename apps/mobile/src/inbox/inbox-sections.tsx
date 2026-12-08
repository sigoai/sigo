import { Text, View } from "react-native";

import { Inset } from "../ui/index.ts";
import { GroupSection, InboxRows, type RowContext } from "./inbox-rows.tsx";
import type { AccountInboxView } from "./inbox-view.ts";

export function InboxSections({ view, context }: { view: AccountInboxView; context: RowContext }) {
  const later = view.snoozed.length
    ? {
        group: "attention" as const,
        rows: view.snoozed.map((entry) => ({ entry, helpers: [] })),
      }
    : undefined;

  return (
    <>
      <View>
        {view.sections.map(
          (section) =>
            section.rows.length > 0 && (
              <GroupSection key={section.group} section={section} context={context} />
            ),
        )}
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
