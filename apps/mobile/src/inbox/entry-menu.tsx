// What a held row of an agent that waits for nothing offers (IOSLend `rowMenu`). One that waits opens Quick reply.
import type { InboxEntry, ExtendedInboxMarkAction } from "@sigo/terminals/contract";

import { useLoanAction } from "../lending/lending-context.ts";
import { ChoiceSheet, Sheet, type SheetController } from "../ui/index.ts";
import { quickReplyMenuItems, type QuickReplyMenuAction } from "./quick-reply-view.ts";

export type EntryMenuChoice = QuickReplyMenuAction | "loan";

export function EntryMenu({
  controller,
  entry,
  onMark,
  onShowInComputers,
}: {
  readonly controller: SheetController<EntryMenuChoice>;
  readonly entry: InboxEntry | null;
  readonly onMark: (entry: InboxEntry, action: ExtendedInboxMarkAction) => void;
  readonly onShowInComputers: (entry: InboxEntry) => void;
}) {
  const loan = useLoanAction(entry ?? undefined);
  return (
    <Sheet controller={controller} testID="entry-menu">
      {entry && (
        <ChoiceSheet<EntryMenuChoice>
          title={entry.title}
          testID="entry-menu"
          options={[
            // Only a request can be put off.
            ...quickReplyMenuItems(entry)
              .filter(({ key }) => key !== "snooze")
              .map(({ key, label, icon }) => ({ value: key, label, icon })),
            ...(loan
              ? [{ value: "loan" as const, label: loan.label, icon: "enter-outline" as const }]
              : []),
          ]}
          onSelect={(choice) => {
            controller.confirm(choice);
            if (choice === "loan") loan?.run();
            else if (choice === "space") onShowInComputers(entry);
            else onMark(entry, choice);
          }}
        />
      )}
    </Sheet>
  );
}
