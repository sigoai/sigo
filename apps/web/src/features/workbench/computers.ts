import type { InboxEntry, TerminalInbox } from "@sigo/terminals/contract";

import type { Computer } from "../environment/computer-list.ts";
import type { InboxState } from "../inbox/inbox-api.ts";

export {
  computerStatus,
  ComputerUnavailable,
  useComputers,
  visibleComputers,
  type Computer,
  type ComputerStatus,
} from "../environment/computer-list.ts";
export { useComputerFilter } from "./computer-filter-preference.ts";

/** Merge each computer's Inbox into one; "Reconnecting" follows only the main area's computer, while other computers' disconnections show as offline dots on group headers. */
export function mergeInboxes(
  computers: readonly Computer[],
  states: readonly InboxState[],
): InboxState {
  const inboxes = states.flatMap(({ inbox }) => (inbox ? [inbox] : []));
  const approvals = inboxes.flatMap(({ approvals }) => approvals ?? []);
  const fallbacks = inboxes.flatMap(({ fallback }) => fallback ?? []);
  const entries: InboxEntry[] = inboxes.flatMap(({ entries }) => entries);
  const current = computers.findIndex((computer) => computer.current);
  const handoff = (current >= 0 ? states[current]?.inbox : undefined)?.handoff;
  const inbox: TerminalInbox | undefined = inboxes.length
    ? {
        entries,
        ...(approvals.length && { approvals }),
        fallback: entries.length === 0 && fallbacks.length ? fallbacks : null,
        ...(handoff && { handoff }),
      }
    : undefined;
  const connection = states[current]?.connection;
  return {
    inbox,
    disconnected: current >= 0 && Boolean(states[current]?.disconnected),
    ...(connection && { connection }),
  };
}
