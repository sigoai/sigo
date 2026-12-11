import { realpath } from "node:fs/promises";
import { basename, dirname, posix, relative, sep } from "node:path";

import type { CoreSession, CoreSessions } from "@sigo/environment/server";
import type {
  FilePanePathAuthorization,
  FilesRootOpenFileTarget,
  FilesRootOpenSpaceTarget,
  TerminalLocation,
} from "@sigo/files/server";
import { nodeFiles, paneTerminals, spacePlace } from "@sigo/layout/contract";
import { readLayout } from "@sigo/layout/server";
import { z } from "zod";

// Shared Companion root target helpers used by both FilesChannels (`root.open_file`, `root.open_space`)
// and Workbench Scratch summon (`POST /api/scratch/summon`) so Files rail and Scratch always agree on
// the exact same root for File panes and empty tabs (SIGO-606).

const coreCwdSchema = z.string().min(1).max(4096).nullish();
const terminalCwdRecordSchema = z.object({
  address: z.string().optional(),
  state: z.enum(["live", "finished"]).optional(),
  cwd: coreCwdSchema,
  foreground: z.object({ cwd: coreCwdSchema }).nullish(),
});
const directoryCwdsSchema = z.object({
  terminals: z.array(terminalCwdRecordSchema).optional(),
});

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

/** Validate an absolute local or remote file path (rejecting NUL bytes and relative paths). */
export function isValidAbsoluteFilePath(filePath: string): boolean {
  if (!filePath || filePath.includes("\0")) return false;
  return filePath.startsWith("/") || WINDOWS_DRIVE_RE.test(filePath);
}

/** Parent directory of a validated absolute file path, handling POSIX and Windows remote paths. */
export function parentDirectoryOfFile(filePath: string, isRemote: boolean): string {
  if (isRemote) {
    const normalized = filePath.replaceAll("\\", "/");
    return posix.dirname(normalized);
  }
  return dirname(filePath);
}

async function canonicalLocalPath(filePath: string): Promise<string | undefined> {
  try {
    return await realpath(filePath);
  } catch {
    try {
      const parent = await realpath(dirname(filePath));
      const name = basename(filePath);
      return name ? `${parent}${sep}${name}` : undefined;
    } catch {
      return undefined;
    }
  }
}

function isInsideRootPath(rootPath: string, filePath: string, remote: boolean): boolean {
  if (remote) {
    const normRoot = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
    const normFile = filePath.replace(/\\/g, "/");
    const rel = posix.relative(normRoot, normFile);
    return Boolean(rel && rel !== "." && !rel.startsWith(".."));
  }
  const rel = relative(rootPath, filePath);
  return Boolean(rel && rel !== "." && !rel.startsWith("..") && !rel.includes("\0"));
}

/**
 * Authorize a file path on `(environmentId, coreId)` by verifying it is either:
 * 1. Pinned in an active `LayoutDocument` `{ file: { path } }` block on that core, or
 * 2. Inside a live terminal's resolved Files root on that core.
 */
export async function authorizeFilePaneTarget(
  coreSessions: CoreSessions,
  environmentId: string,
  target: FilesRootOpenFileTarget,
  signal: AbortSignal,
  resolveRootPath: (core: CoreSession, cwd: string, signal: AbortSignal) => Promise<string>,
): Promise<FilePanePathAuthorization | undefined> {
  if (target.environmentId !== environmentId) return undefined;
  if (!isValidAbsoluteFilePath(target.path)) return undefined;
  const core = await coreSessions.find(target.coreId, signal);
  if (!core || signal.aborted) return undefined;
  const isRemote = Boolean(core.machine);
  const canonicalTarget = isRemote ? target.path : await canonicalLocalPath(target.path);

  // 1. Check active `LayoutDocument` (`herdr-app`) `{ file: { path } }` blocks on this core.
  const layout = await readLayout(core.documents(signal)).catch(() => undefined);
  if (layout?.value) {
    for (const space of layout.value.spaces) {
      for (const tab of space.tabs) {
        for (const pinnedPath of nodeFiles(tab.root)) {
          if (pinnedPath === target.path) return "layout";
          if (!isRemote && canonicalTarget) {
            const canonicalPinned = await canonicalLocalPath(pinnedPath);
            if (canonicalPinned && canonicalPinned === canonicalTarget) return "layout";
          }
        }
      }
    }
  }

  // 2. Check whether the path lies inside any live terminal's Files root on this core.
  const directory = directoryCwdsSchema.safeParse(core.directory);
  const terminals = directory.data?.terminals ?? [];
  const seenCwds = new Set<string>();
  const targetToCheck = canonicalTarget ?? target.path;
  for (const terminal of terminals) {
    if (signal.aborted) return undefined;
    if (terminal.state === "finished") continue;
    const cwd = terminal.foreground?.cwd ?? terminal.cwd;
    if (!cwd || seenCwds.has(cwd)) continue;
    seenCwds.add(cwd);
    try {
      const rootPath = await resolveRootPath(core, cwd, signal);
      if (isInsideRootPath(rootPath, targetToCheck, isRemote)) {
        return "terminal_root";
      }
    } catch {
      // Ignore terminals whose cwd cannot be resolved into a Files root.
    }
  }

  return undefined;
}

/**
 * Resolve a Space's canonical Project directory on `core` using the same `spacePlace` rule
 * used by sidebar Spaces and `coreTerminalLauncher.spaceCwd`: first terminal in the Space with a
 * known cwd, falling back to `space.folder`.
 */
export async function resolveSpaceCwd(
  core: CoreSession,
  spaceId: string,
  signal: AbortSignal,
  extraCwds?: ReadonlyMap<string, string>,
): Promise<string | undefined> {
  const layout = await readLayout(core.documents(signal)).catch(() => undefined);
  const space = layout?.value?.spaces.find(({ id }) => id === spaceId);
  if (!space) return undefined;

  const cwds = new Map<string, string>(extraCwds);
  const directory = directoryCwdsSchema.safeParse(core.directory);
  for (const terminal of directory.data?.terminals ?? []) {
    if (!terminal.address || terminal.state === "finished") continue;
    const cwd = terminal.foreground?.cwd ?? terminal.cwd;
    if (cwd && !cwds.has(terminal.address)) {
      cwds.set(terminal.address, cwd);
    }
  }

  const place = spacePlace(space, cwds);
  if (place) return place;

  // Fallback for spaces whose terminals lack cached directory cwds: query `terminal.get`.
  for (const address of paneTerminals(space)) {
    if (signal.aborted) return undefined;
    const facts = terminalCwdRecordSchema.safeParse(
      await core.terminal(address, signal).catch(() => undefined),
    );
    const cwd = facts.data?.foreground?.cwd ?? facts.data?.cwd;
    if (cwd) return cwd;
  }

  return undefined;
}

/** Resolve a Space target on `(environmentId, coreId)` into a `TerminalLocation` for `FilesReader`. */
export async function resolveSpaceLocation(
  coreSessions: CoreSessions,
  environmentId: string,
  target: FilesRootOpenSpaceTarget,
  signal: AbortSignal,
  extraCwds?: (coreId: string) => ReadonlyMap<string, string> | undefined,
): Promise<TerminalLocation | undefined> {
  if (target.environmentId !== environmentId) return undefined;
  const core = await coreSessions.find(target.coreId, signal);
  if (!core) return undefined;
  const cwd = await resolveSpaceCwd(core, target.spaceId, signal, extraCwds?.(core.coreId));
  if (!cwd) return undefined;
  const machine = core.machine;
  const machineMeta = machine ? { machineId: machine.id, machineName: machine.name } : {};
  return {
    cwd,
    isRemoteMachine: Boolean(machine),
    ...machineMeta,
  };
}
