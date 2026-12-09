import type { FilesChannelClient } from "@sigo/files/client";
import type { FilesSearchEntry } from "@sigo/files/contract";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { ChatFileMatch, SearchChatFiles } from "../../ui/index.ts";

// Files for the Chat composer's `@` picker (decision 0090), searched on the terminal's computer through the Files
// channel, like the Files rail.

const PICKER_ROWS = 8;

/**
 * What goes after `@` for a file: relative to the agent's folder when the file is inside it, otherwise absolute, so
 * the agent finds it either way. Paths with spaces are quoted, as Claude Code reads them.
 */
export function chatMention(
  path: string,
  rootPath: string | undefined,
  cwd: string | undefined,
): string {
  const absolute = rootPath ? `${rootPath.replace(/\/$/, "")}/${path}` : undefined;
  const folder = cwd?.replace(/\/$/, "");
  let mention = path;
  if (absolute && folder) {
    mention = absolute.startsWith(`${folder}/`) ? absolute.slice(folder.length + 1) : absolute;
  }
  return /\s/.test(mention) ? `"${mention}"` : mention;
}

/** A search hit as a picker row: the name with its own share of the match spans, and the folder it sits in. */
export function chatFileMatch(
  entry: FilesSearchEntry,
  rootPath: string | undefined,
  cwd: string | undefined,
): ChatFileMatch {
  const slash = entry.path.lastIndexOf("/");
  const offset = slash + 1;
  const matches = (entry.matches ?? [])
    .filter(([, end]) => end > offset)
    .map(([start, end]) => [Math.max(start, offset) - offset, end - offset] as const);
  return {
    mention: chatMention(entry.path, rootPath, cwd),
    name: entry.path.slice(offset),
    dir: slash > 0 ? entry.path.slice(0, slash) : "",
    ...(matches.length > 0 && { matches }),
  };
}

/** Searches the files of the root the terminal works in. */
export function chatFileSearch(
  files: FilesChannelClient,
  reference: TerminalReference,
  cwd: string | undefined,
): SearchChatFiles {
  return async (query, signal) => {
    const root = await files.openRoot(reference, { priority: "pane", signal });
    const reply = await files.search(root.handle, query, { priority: "pane", signal, limit: 40 });
    return reply.entries
      .filter((entry) => entry.kind === "file")
      .slice(0, PICKER_ROWS)
      .map((entry) => chatFileMatch(entry, root.rootPath, cwd));
  };
}
