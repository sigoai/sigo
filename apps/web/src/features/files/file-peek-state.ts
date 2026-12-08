import type { FilesTreeSnapshot } from "@sigo/files/client";
import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

// File Peek targets and remembered width preference (Decision 0081, FilePeek & FilePeekWide boards, SIGO-421).
// Stores ONLY the user's preferred pixel width in localStorage — file content is NEVER persisted.

/** Default Peek width: 100 columns of monospace code (Decision 0081). */
export const FILE_PEEK_DEFAULT_WIDTH = 820;
/** Minimum draggable Peek width. */
export const FILE_PEEK_MIN_WIDTH = 420;
/** Minimum visible pane-grid width before Peek snaps to cover the pane grid cleanly (Decision 0081). */
export const FILE_PEEK_MIN_REMAINING_GRID = 320;
/** 1px outset so covered panes' Needs you rings do not bleed around the sheet (FilePeek.dc.html). */
export const FILE_PEEK_OUTSET_PX = 1;
/** Persisted width key (registered in docs/agents/storage-dictionary.md). */
export const FILE_PEEK_WIDTH_STORAGE_KEY = "sigo:files-peek-width";

const storedWidthSchema = z.coerce.number().int().min(FILE_PEEK_MIN_WIDTH).max(4000);

export interface FilePeekTarget {
  readonly environmentId: string;
  readonly rootHandle: string;
  readonly rootName: string;
  readonly rootPath?: string | undefined;
  readonly path: string;
  readonly revision: number;
  readonly computerName?: string | undefined;
  readonly isRemoteComputer: boolean;
  readonly origin: "rail" | "terminal";
  /** Display title of the terminal that opened this Peek (FilePeek `fromTerminal` status strip). */
  readonly sourceTerminalTitle?: string;
  /** Terminal reference that opened this Peek, used to restore focus on close. */
  readonly sourceTerminal?: TerminalReference;
  /** Optional 1-based line number to scroll to and highlight (from `path:line`). */
  readonly targetLine?: number;
  /** Initial viewer mode when opened (`"diff"` when opened while "Changed files only" is active). */
  readonly defaultView?: "file" | "diff";
}

/**
 * Transition an open Peek target to a path chosen from the Files rail tree (e.g., ArrowUp/ArrowDown browsing).
 * Switches root metadata to the rail's active root so browsing away from an outside-root terminal Peek never fails with `outside_root`,
 * and strips terminal-origin fields without assigning `undefined` under `exactOptionalPropertyTypes`.
 */
export function selectPeekPathFromRail(
  current: FilePeekTarget,
  snapshot: FilesTreeSnapshot,
  nextPath: string,
  fallbackComputerName?: string,
): FilePeekTarget {
  const {
    sourceTerminalTitle: _sourceTerminalTitle,
    sourceTerminal: _sourceTerminal,
    targetLine: _targetLine,
    rootPath: _rootPath,
    computerName: _computerName,
    ...base
  } = current;
  const activeRoot = snapshot.activeRoot;
  const rootSuffix = activeRoot ? `:${activeRoot.handle}` : undefined;
  const railEnvId =
    activeRoot && rootSuffix && snapshot.activeRootKey?.endsWith(rootSuffix)
      ? snapshot.activeRootKey.slice(0, -rootSuffix.length)
      : undefined;
  const nextRootPath = activeRoot ? activeRoot.rootPath : current.rootPath;
  const nextComputerName = activeRoot
    ? (snapshot.computerName ?? fallbackComputerName)
    : (current.computerName ?? fallbackComputerName);

  return {
    ...base,
    ...(railEnvId ? { environmentId: railEnvId } : {}),
    ...(activeRoot
      ? {
          rootHandle: activeRoot.handle,
          rootName: activeRoot.name,
          revision: activeRoot.revision,
          isRemoteComputer: snapshot.isRemoteComputer || activeRoot.isRemoteMachine,
        }
      : {}),
    ...(nextRootPath !== undefined ? { rootPath: nextRootPath } : {}),
    ...(nextComputerName ? { computerName: nextComputerName } : {}),
    path: nextPath,
    origin: "rail",
    defaultView: snapshot.changedOnly ? "diff" : "file",
  };
}

export function clampPeekWidth(width: number): number {
  if (!Number.isFinite(width)) return FILE_PEEK_DEFAULT_WIDTH;
  return Math.max(FILE_PEEK_MIN_WIDTH, Math.min(4000, Math.round(width)));
}

export function readStoredPeekWidth(): number {
  try {
    const raw = localStorage.getItem(FILE_PEEK_WIDTH_STORAGE_KEY);
    if (raw === null) return FILE_PEEK_DEFAULT_WIDTH;
    const parsed = storedWidthSchema.safeParse(raw);
    return parsed.success ? parsed.data : FILE_PEEK_DEFAULT_WIDTH;
  } catch {
    // Storage disabled: fall back to default 820px width.
    return FILE_PEEK_DEFAULT_WIDTH;
  }
}

export function writeStoredPeekWidth(width: number): void {
  const clamped = clampPeekWidth(width);
  try {
    localStorage.setItem(FILE_PEEK_WIDTH_STORAGE_KEY, String(clamped));
  } catch {
    // Persistence failure should not block dragging the Peek edge in memory.
  }
}
