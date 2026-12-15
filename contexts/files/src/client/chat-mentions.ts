import type { TerminalReference } from "@sigo/terminals/contract";

import { FILES_IMAGE_MAX_BYTES, type FilesSearchEntry } from "../contract.ts";
import type { FilesChannelClient } from "./files-channel-client.ts";

// Files for the Chat composer's `@` picker (decision 0090), searched on the terminal's computer through the Files
// channel, like the Files rail. Shared by Chat on web and on the phone.

/**
 * A file or folder the `@` picker offers: `mention` is the text inserted after `@` (a folder's ends in `/`), `matches`
 * mark the typed part of `name`.
 */
export interface ChatFileMatch {
  readonly mention: string;
  readonly folder?: true | undefined;
  readonly name: string;
  readonly dir: string;
  readonly matches?: readonly (readonly [number, number])[] | undefined;
}

/** Files matching what follows `@`, best first; an empty query or one ending in `/` lists that folder. */
export type SearchChatFiles = (
  query: string,
  signal: AbortSignal,
) => Promise<readonly ChatFileMatch[]>;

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

/**
 * A search hit or folder entry as a picker row: the name with its own share of the match spans, and the folder it
 * sits in. A folder's mention ends in `/`, so picking it lists what is inside.
 */
export function chatFileMatch(
  entry: FilesSearchEntry,
  rootPath: string | undefined,
  cwd: string | undefined,
): ChatFileMatch {
  const folder = entry.kind === "dir";
  const slash = entry.path.lastIndexOf("/");
  const offset = slash + 1;
  const matches = (entry.matches ?? [])
    .filter(([, end]) => end > offset)
    .map(([start, end]) => [Math.max(start, offset) - offset, end - offset] as const);
  return {
    mention: chatMention(entry.path, rootPath, cwd) + (folder ? "/" : ""),
    ...(folder && { folder }),
    name: entry.path.slice(offset) + (folder ? "/" : ""),
    dir: slash > 0 ? entry.path.slice(0, slash) : "",
    ...(matches.length > 0 && { matches }),
  };
}

/**
 * The root-relative folder to list for a query that is empty or ends in `/` (relative to the agent's folder, as
 * mentions are); undefined when it points outside the root.
 */
export function chatListedFolder(
  query: string,
  rootPath: string | undefined,
  cwd: string | undefined,
): string | undefined {
  if (/^[/~]/.test(query) || query.split("/").includes("..")) return undefined;
  const root = rootPath?.replace(/\/$/, "");
  const folder = cwd?.replace(/\/$/, "");
  const base = root && folder?.startsWith(`${root}/`) ? folder.slice(root.length + 1) : "";
  return [base, query.replace(/\/$/, "")].filter(Boolean).join("/");
}

/**
 * Files and folders of the root the terminal works in, like Claude Code's own `@`: nothing typed yet, or a path
 * ending in `/`, lists that folder; anything else searches by name.
 */
export function chatFileSearch(
  files: FilesChannelClient,
  reference: TerminalReference,
  cwd: string | undefined,
): SearchChatFiles {
  return async (query, signal) => {
    const root = await files.openRoot(reference, { priority: "pane", signal });
    const listed = query === "" || query.endsWith("/");
    const folder = listed ? chatListedFolder(query, root.rootPath, cwd) : undefined;
    if (listed && folder === undefined) return [];
    const entries =
      folder === undefined
        ? (await files.search(root.handle, query, { priority: "pane", signal, limit: 40 })).entries
        : (await files.listDir(root.handle, folder, { priority: "pane", signal })).entries.filter(
            (entry) => !entry.ignored && entry.name !== ".git",
          );
    return (
      entries
        // shortcut: a folder with spaces in its path cannot be browsed (`@` stops at a space); upgrade with chips.
        .filter(
          (entry) => entry.kind === "file" || (entry.kind === "dir" && !/\s/.test(entry.path)),
        )
        .slice(0, PICKER_ROWS)
        .map((entry) => chatFileMatch(entry, root.rootPath, cwd))
    );
  };
}

/** Reads an image a Chat message was sent with, or `null` when it is gone, too large or not an image. */
export type ReadChatImage = (path: string, signal: AbortSignal) => Promise<Blob | null>;

/**
 * An image a Chat message was sent with (decision 0089), read from the terminal's computer for its thumbnail: Chat
 * saved it there and typed its absolute path (ADR-0027), which resolves like a path clicked in the terminal.
 */
export function chatImageRead(
  files: FilesChannelClient,
  reference: TerminalReference,
): ReadChatImage {
  const read = chatImageReadBytes(files, reference);
  return async (path, signal) => {
    const image = await read(path, signal);
    return image ? new Blob([new Uint8Array(image.bytes)], { type: image.mime }) : null;
  };
}

export function chatImageReadBytes(
  files: FilesChannelClient,
  reference: TerminalReference,
): (path: string, signal: AbortSignal) => Promise<{ bytes: Uint8Array; mime: string } | null> {
  return async (path: string, signal: AbortSignal) => {
    if (!files.resolveTerminalPath) return null;
    const resolved = await files.resolveTerminalPath(
      reference,
      { kind: "path", value: path },
      { priority: "pane", signal },
    );
    if (!resolved.found || !resolved.root || !resolved.relativePath) return null;
    const reply = await files.readFile(resolved.root.handle, resolved.relativePath, {
      priority: "pane",
      signal,
      maxBytes: FILES_IMAGE_MAX_BYTES,
    });
    if (reply.partial || reply.meta.kind !== "image") return null;
    return { bytes: reply.bytes, mime: reply.meta.mime };
  };
}
