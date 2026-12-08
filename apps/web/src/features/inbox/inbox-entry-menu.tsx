import type { InboxEntry, InboxMarkAction } from "@sigo/terminals/contract";
import { BellOff, Check, Clock, Ellipsis } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import type { ComputerScope } from "../environment/environment-api.ts";
import { markInbox } from "./inbox-api.ts";

// Sidebar Inbox entry menu (Web/desktop counterpart to the long-press menu on the IOSQuickReply board):
// mark as read, remind in 1 hour, or mute this terminal. Marks are stored on the Environment and propagate via
// the Inbox stream so all Trusted devices stay consistent.

/** Applies an Inbox mark; delegates error reporting to `onError` without mutating local styles optimistically. */
export function applyMark(
  client: ComputerScope,
  entry: InboxEntry,
  action: InboxMarkAction,
  onError: () => void,
) {
  void markInbox(client, entry, action).catch(onError);
}

export function InboxEntryMenu({
  entry,
  onMark,
}: {
  entry: InboxEntry;
  onMark: (entry: InboxEntry, action: InboxMarkAction) => void;
}) {
  const { mark } = entry;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More actions for ${entry.title}`}
        className="grid size-6 flex-none place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-fill-hover focus-visible:opacity-100 data-[state=open]:opacity-100"
      >
        <Ellipsis className="size-3.5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={mark.read} onSelect={() => onMark(entry, "read")}>
          <Check aria-hidden="true" />
          Mark as read
        </DropdownMenuItem>
        {entry.group === "attention" && mark.snoozedUntil === null && (
          <DropdownMenuItem onSelect={() => onMark(entry, "snooze")}>
            <Clock aria-hidden="true" />
            Remind in 1 hour
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          variant={mark.muted ? "default" : "destructive"}
          onSelect={() => onMark(entry, mark.muted ? "unmute" : "mute")}
        >
          <BellOff aria-hidden="true" />
          {mark.muted ? "Unmute this terminal" : "Mute this terminal"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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
