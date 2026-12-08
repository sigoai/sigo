import type { TerminalReference } from "@sigo/terminals/contract";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { folderName, isOffline } from "../inbox/inbox-view.ts";

// Sidebar top "Jump to terminal or Space" (IPadSplit): searches terminals across each account computer's Inbox
// (including helper and degraded terminals without reported state), and searches computers in "My computers".
// Real Spaces are browsed per computer first since search does not index layouts across all computers (SIGO-201), so Spaces still match computers only.

export interface TerminalHit {
  reference: TerminalReference;
  title: string;
  /** Last segment of working directory; used for right-pane subtitle, does not represent a Space. */
  folder: string | undefined;
  computerName: string;
  offline: boolean;
}

export interface ComputerHit {
  id: string;
  name: string;
  offline: boolean;
}

export interface SidebarSearchResult {
  terminals: TerminalHit[];
  computers: ComputerHit[];
}

function matches(query: string, ...fields: (string | null)[]) {
  return fields.some((field) => field?.toLocaleLowerCase("en-US").includes(query));
}

/** Case-insensitive match across title, directory, terminal address, and computer name; empty query returns no results. */
export function searchSidebar(
  inboxes: readonly ComputerInbox[],
  rawQuery: string,
): SidebarSearchResult {
  const query = rawQuery.trim().toLocaleLowerCase("en-US");
  if (!query) return { terminals: [], computers: [] };
  const terminals: TerminalHit[] = [];
  const computers: ComputerHit[] = [];
  for (const inbox of inboxes) {
    const { computer } = inbox;
    const offline = isOffline(inbox);
    if (matches(query, computer.name))
      computers.push({ id: computer.id, name: computer.name, offline });
    const listed = [
      ...(inbox.inbox?.entries ?? []).map(({ reference, title, cwd }) => ({
        reference,
        title,
        cwd,
      })),
      ...(inbox.inbox?.fallback ?? []).map(({ reference, title }) => ({
        reference,
        title,
        cwd: null,
      })),
    ];
    for (const { reference, title, cwd } of listed)
      if (matches(query, title, cwd, reference.address, computer.name))
        terminals.push({
          reference,
          title,
          folder: folderName(cwd) || undefined,
          computerName: computer.name,
          offline,
        });
  }
  return { terminals, computers };
}
