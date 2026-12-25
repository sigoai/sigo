import type { TerminalReference } from "@sigo/terminals/contract";

import type { OpenedSpaceTarget } from "../account/computer-tree-section.tsx";
import type { IndexedSpace } from "../account/computers-home.tsx";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { folderName, isOffline } from "../inbox/inbox-view.ts";

// Sidebar top "Jump to terminal or Space" (IPadSplit) and phone Spaces navigation search (IOSSpaces):
// searches Spaces (name, branch, computer), Terminals across every account computer's Inbox, and Computers.

export interface SpaceHit {
  readonly target: OpenedSpaceTarget;
  readonly offline: boolean;
}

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
  spaces: SpaceHit[];
  terminals: TerminalHit[];
  computers: ComputerHit[];
}

function matches(query: string, ...fields: (string | null | undefined)[]) {
  return fields.some((field) => field?.toLocaleLowerCase("en-US").includes(query));
}

/** Case-insensitive match across Space names/branches, terminal titles/directories/addresses, and computer names. */
export function searchSidebar(
  inboxes: readonly ComputerInbox[],
  rawQuery: string,
  indexedSpaces: readonly IndexedSpace[] = [],
): SidebarSearchResult {
  const query = rawQuery.trim().toLocaleLowerCase("en-US");
  if (!query) return { spaces: [], terminals: [], computers: [] };
  const spaces: SpaceHit[] = [];
  const terminals: TerminalHit[] = [];
  const computers: ComputerHit[] = [];
  for (const space of indexedSpaces) {
    if (matches(query, space.name, space.branch, space.computerName)) {
      spaces.push({
        target: {
          environmentId: space.environmentId,
          computerName: space.computerName,
          coreId: space.coreId,
          spaceId: space.spaceId,
          spaceName: space.name,
          ...(space.branch !== undefined && { branch: space.branch }),
        },
        offline: space.offline,
      });
    }
  }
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
      if (matches(query, title, cwd, reference.terminalId, computer.name))
        terminals.push({
          reference,
          title,
          folder: folderName(cwd) || undefined,
          computerName: computer.name,
          offline,
        });
  }
  return { spaces, terminals, computers };
}
