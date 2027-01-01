import type { ExtendedInboxMarkAction, InboxEntry } from "@sigo/terminals/contract";
import { Pencil, Trash2, Bell, BellOff, Check, Clock, Ellipsis, Pin, PinOff } from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { LendIcon } from "../lending/lend-icon.tsx";
import { useLoanAction } from "../lending/lending-context.ts";
import type { SidebarAgent } from "../shell/sidebar/agents.ts";
import { useAccountInbox } from "./account-inbox.ts";
import { useSelection } from "./agent-selection.tsx";

// Menu of an agent's row (DeskShell board, `rowMenu`). The computer keeps the marks, so every
// trusted device shows the same ones.

export type MarkEntry = (action: ExtendedInboxMarkAction) => void;

/** The parts of one menu kind, so the button's menu and the right-click menu hold the same items. */
interface MenuParts {
  Item: ComponentType<{ disabled?: boolean; onSelect?: () => void; children?: ReactNode }>;
  Separator: ComponentType;
}

const DROPDOWN: MenuParts = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
};

export const CONTEXT: MenuParts = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
};

export function MarkItems({
  entry,
  parts: { Item, Separator },
}: {
  entry: InboxEntry;
  parts: MenuParts;
}) {
  const { mark } = entry;
  const { mark: markEntry } = useAccountInbox();
  const onMark: MarkEntry = (action) => markEntry(entry, action);
  const loan = useLoanAction(entry);
  const snoozed = mark.snoozedUntil !== null;
  return (
    <>
      <Item onSelect={() => onMark(mark.pinned ? "unpin" : "pin")}>
        {mark.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        {mark.pinned ? "Unpin" : "Pin"}
      </Item>
      <Item disabled={!mark.read} onSelect={() => onMark("unread")}>
        <Check aria-hidden="true" />
        Mark as unread
      </Item>
      <Item onSelect={() => onMark(snoozed ? "unsnooze" : "snooze")}>
        <Clock aria-hidden="true" />
        {snoozed ? "Cancel reminder" : "Remind in 1 hour"}
      </Item>
      <Separator />
      <Item onSelect={() => onMark(mark.muted ? "unmute" : "mute")}>
        {mark.muted ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />}
        {mark.muted ? "Unmute" : "Mute (push only)"}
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

interface EntryMenuProps {
  row: SidebarAgent;
  onRename?: () => void;
}

function EntryItems({ row, onRename, parts }: EntryMenuProps & { parts: MenuParts }) {
  const { selection, remove } = useSelection();
  const { mark } = useAccountInbox();
  const { Item, Separator } = parts;
  const selected = selection.has(row.key) ? selection.selected : [];
  if (selected.length > 1) {
    const pin = selected.filter(({ entry }) => !entry.mark.pinned);
    const read = selected.filter(({ entry }) => !entry.mark.read);
    const remind = selected.filter(({ entry }) => entry.mark.snoozedUntil === null);
    return (
      <>
        <Item
          disabled={!pin.length}
          onSelect={() => pin.forEach(({ entry }) => mark(entry, "pin"))}
        >
          <Pin aria-hidden="true" />
          Pin
        </Item>
        <Item
          disabled={!read.length}
          onSelect={() => read.forEach(({ entry }) => mark(entry, "read"))}
        >
          <Check aria-hidden="true" />
          Mark as read
        </Item>
        <Item
          disabled={!remind.length}
          onSelect={() => remind.forEach(({ entry }) => mark(entry, "snooze"))}
        >
          <Clock aria-hidden="true" />
          Remind in 1 hour
        </Item>
        <Separator />
        <Item onSelect={() => remove(selected)}>
          <Trash2 aria-hidden="true" />
          Delete {selected.length}…
        </Item>
      </>
    );
  }
  return (
    <>
      {!row.withoutTab && onRename && (
        <Item onSelect={onRename}>
          <Pencil aria-hidden="true" />
          Rename
        </Item>
      )}
      <MarkItems entry={row.entry} parts={parts} />
      <Separator />
      <Item onSelect={() => remove([row])}>
        <Trash2 aria-hidden="true" />
        Delete…
      </Item>
    </>
  );
}

export function EntryMenuButton(props: EntryMenuProps) {
  const { entry } = props.row;
  const { selection } = useSelection();
  return (
    <DropdownMenu onOpenChange={(open) => selection.openMenu(props.row.key, open)}>
      <DropdownMenuTrigger
        aria-label={`More actions for ${entry.title}`}
        className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle opacity-0 outline-none group-focus-within:opacity-100 group-hover:opacity-100 hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:opacity-100"
      >
        <Ellipsis className="size-3.5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <EntryItems {...props} parts={DROPDOWN} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Right-click on a row: the items of its button, at the pointer. */
export function EntryContextMenu({ children, ...props }: EntryMenuProps & { children: ReactNode }) {
  const { entry } = props.row;
  const { selection } = useSelection();
  return (
    <ContextMenu onOpenChange={(open) => selection.openMenu(props.row.key, open)}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent aria-label={entry.title}>
        <EntryItems {...props} parts={CONTEXT} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
