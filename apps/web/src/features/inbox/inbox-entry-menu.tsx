import type { ExtendedInboxMarkAction, InboxEntry } from "@sigo/terminals/contract";
import { Bell, BellOff, Check, Clock, Ellipsis, Mail } from "lucide-react";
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
import type { ComputerScope } from "../environment/environment-api.ts";
import { markInbox } from "./inbox-api.ts";

// Sidebar Inbox entry menu (DeskSidebarMenus board, decision 0160; Web/desktop counterpart to the long-press menu on
// the IOSQuickReply board): mark as read or unread, remind in 1 hour, mute. The row's ⋯ button and a right-click on
// the row open the same items. Marks are stored on the Environment and propagate via the Inbox stream so all Trusted
// devices stay consistent.

export type MarkEntry = (entry: InboxEntry, action: ExtendedInboxMarkAction) => void;

/** Applies an Inbox mark; delegates error reporting to `onError` without mutating local styles optimistically. */
export function applyMark(
  client: ComputerScope,
  entry: InboxEntry,
  action: ExtendedInboxMarkAction,
  onError: () => void,
) {
  void markInbox(client, entry, action).catch(onError);
}

/** The row parts of one menu kind, so the dropdown and the context menu draw the same item list. */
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

function InboxEntryItems({
  entry,
  onMark,
  parts: { Item, Separator, Note },
}: {
  entry: InboxEntry;
  onMark: MarkEntry;
  parts: MenuParts;
}) {
  const { mark } = entry;
  // Only a request waiting on you can come back later; the row stays, with the reason (decision 0160).
  const snoozeNote =
    mark.snoozedUntil !== null
      ? "Snoozed"
      : entry.group === "attention"
        ? undefined
        : "Needs you only";
  return (
    <>
      {/* shortcut: Pin (SIGO-278) stays out until Inbox rows draw the pin and a Pinned section; add it back with them. */}
      <Item onSelect={() => onMark(entry, mark.read ? "unread" : "read")}>
        {mark.read ? <Mail aria-hidden="true" /> : <Check aria-hidden="true" />}
        {mark.read ? "Mark as unread" : "Mark as read"}
      </Item>
      <Item disabled={snoozeNote !== undefined} onSelect={() => onMark(entry, "snooze")}>
        <Clock aria-hidden="true" />
        Remind in 1 hour
        {snoozeNote && <Note>{snoozeNote}</Note>}
      </Item>
      <Separator />
      {/* Unmute undoes it, so Mute is a plain row, not a danger row. */}
      <Item onSelect={() => onMark(entry, mark.muted ? "unmute" : "mute")}>
        {mark.muted ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />}
        {mark.muted ? "Unmute" : "Mute"}
        {!mark.muted && <Note>Push only</Note>}
      </Item>
    </>
  );
}

export function InboxEntryMenu({ entry, onMark }: { entry: InboxEntry; onMark: MarkEntry }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More actions for ${entry.title}`}
        className="grid size-6 flex-none place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 group-data-[state=open]:opacity-100 hover:bg-fill-hover focus-visible:opacity-100 data-[state=open]:opacity-100"
      >
        <Ellipsis className="size-3.5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <InboxEntryItems entry={entry} onMark={onMark} parts={DROPDOWN} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Right-click on an Inbox row: the same items as its ⋯ button, at the pointer. */
export function InboxEntryContextMenu({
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
        <InboxEntryItems entry={entry} onMark={onMark} parts={CONTEXT} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Muted badge: small bell icon after the title, announced as "Muted" to screen readers. */
export function MutedBadge() {
  return (
    <span className="flex flex-none items-center text-fg-subtle" title="Muted">
      <BellOff className="size-3" aria-hidden="true" />
      <span className="sr-only">Muted</span>
    </span>
  );
}
