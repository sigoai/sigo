import type { ExtendedInboxMarkAction, InboxEntry } from "@sigo/terminals/contract";
import {
  AlarmClockOff,
  Bell,
  BellOff,
  Check,
  Clock,
  Ellipsis,
  Mail,
  Pin,
  PinOff,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { LendIcon } from "../lending/lend-icon.tsx";
import { useLoanAction } from "../lending/lending-context.ts";

// Menu of an agent's row (DeskShell board, `rowMenu`). The computer keeps the marks, so every
// trusted device shows the same ones.

export type MarkEntry = (action: ExtendedInboxMarkAction) => void;

/** The parts of one menu kind, so the button's menu and the right-click menu hold the same items. */
interface MenuParts {
  Item: ComponentType<{ disabled?: boolean; onSelect?: () => void; children?: ReactNode }>;
  Separator: ComponentType;
  Note: ComponentType<{ children?: ReactNode }>;
}

const DROPDOWN: MenuParts = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Note: DropdownMenuShortcut,
};

const CONTEXT: MenuParts = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Note: ContextMenuShortcut,
};

function EntryItems({
  entry,
  onMark,
  parts: { Item, Separator, Note },
}: {
  entry: InboxEntry;
  onMark: MarkEntry;
  parts: MenuParts;
}) {
  const { mark, group } = entry;
  const loan = useLoanAction(entry);
  const snoozed = mark.snoozedUntil !== null;
  return (
    <>
      <Item onSelect={() => onMark(mark.pinned ? "unpin" : "pin")}>
        {mark.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        {mark.pinned ? "Unpin" : "Pin"}
      </Item>
      <Item onSelect={() => onMark(mark.read ? "unread" : "read")}>
        {mark.read ? <Mail aria-hidden="true" /> : <Check aria-hidden="true" />}
        {mark.read ? "Mark as unread" : "Mark as read"}
      </Item>
      {snoozed ? (
        <Item onSelect={() => onMark("unsnooze")}>
          <AlarmClockOff aria-hidden="true" />
          Cancel reminder
        </Item>
      ) : (
        <Item disabled={group !== "attention"} onSelect={() => onMark("snooze")}>
          <Clock aria-hidden="true" />
          Remind in 1 hour
          {group !== "attention" && <Note>Needs you only</Note>}
        </Item>
      )}
      <Separator />
      <Item onSelect={() => onMark(mark.muted ? "unmute" : "mute")}>
        {mark.muted ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />}
        {mark.muted ? "Unmute" : "Mute"}
        {!mark.muted && <Note>Push only</Note>}
      </Item>
      {loan && (
        <Item onSelect={loan.run}>
          <LendIcon />
          {loan.label}
        </Item>
      )}
    </>
  );
}

/** The way to the menu for the keyboard. A pointer opens it with a right click on the row. */
export function EntryMenuButton({ entry, onMark }: { entry: InboxEntry; onMark: MarkEntry }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More actions for ${entry.title}`}
        className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle opacity-0 outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:opacity-100"
      >
        <Ellipsis className="size-3.5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <EntryItems entry={entry} onMark={onMark} parts={DROPDOWN} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Right-click on a row: the items of its button, at the pointer. */
export function EntryContextMenu({
  entry,
  onMark,
  children,
}: {
  entry: InboxEntry;
  onMark: MarkEntry;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent aria-label={entry.title}>
        <EntryItems entry={entry} onMark={onMark} parts={CONTEXT} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
