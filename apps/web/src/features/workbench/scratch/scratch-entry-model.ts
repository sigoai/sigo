import type { TerminalDirectory } from "@sigo/terminals/contract";

import { focusedRootKey, type FocusedRootTarget } from "../focused-root.ts";

export type DirectoryTerminal = TerminalDirectory["cores"][number]["terminals"][number];

export interface ScratchTerminalMatch {
  readonly coreId: string;
  readonly terminal: DirectoryTerminal;
  readonly coreTerminals: readonly DirectoryTerminal[];
}

function normalizeRootPath(path: string): string {
  const unified = path.replaceAll("\\", "/");
  if (unified.length > 1) return unified.replace(/\/+$/, "");
  return unified;
}

function macosPrivateAlias(path: string): string | null {
  if (
    path === "/private/tmp" ||
    path.startsWith("/private/tmp/") ||
    path === "/private/var" ||
    path.startsWith("/private/var/") ||
    path === "/private/etc" ||
    path.startsWith("/private/etc/")
  ) {
    return path.slice("/private".length);
  }
  return null;
}

function isDirectWithin(path: string, root: string): boolean {
  if (path === root) return true;
  if (root === "/") return path.startsWith("/");
  return path.startsWith(`${root}/`);
}

/** Whether `path` equals `root` or lies inside it (accounting for macOS `/private` symlinks). */
export function isPathWithinRoot(path: string, root: string): boolean {
  const normPath = normalizeRootPath(path);
  const normRoot = normalizeRootPath(root);
  if (isDirectWithin(normPath, normRoot)) return true;
  const pathAlias = macosPrivateAlias(normPath);
  const rootAlias = macosPrivateAlias(normRoot);
  if (pathAlias && isDirectWithin(pathAlias, normRoot)) return true;
  if (rootAlias && isDirectWithin(normPath, rootAlias)) return true;
  if (pathAlias && rootAlias && isDirectWithin(pathAlias, rootAlias)) return true;
  return false;
}

/**
 * Whether a live Scratch terminal is running a foreground command distinct from the root shell.
 * Prefers server-derived `scratch.foregroundBusy` (which catches child shells and shell scripts),
 * falling back to `program.key !== "shell"` when talking to older Host daemon versions or minimal fixtures.
 */
export function isScratchForegroundRunning(terminal: DirectoryTerminal | undefined): boolean {
  if (!terminal || terminal.state !== "live" || terminal.scratch === undefined) return false;
  if (terminal.scratch.foregroundBusy !== undefined) return terminal.scratch.foregroundBusy;
  return terminal.program !== undefined && terminal.program.key !== "shell";
}

/**
 * Cache key for remembering the server-resolved Scratch root of a focused target across hides.
 * Incorporates mutable terminal `cwd` / space `folder` hints so `cd` to another repo does not reuse an old root.
 */
export function scratchKnownRootKey(target: FocusedRootTarget | undefined): string | null {
  const base = focusedRootKey(target);
  if (!base || !target) return null;
  if (target.kind === "terminal") return `${base}\0${target.cwd ?? ""}`;
  if (target.kind === "space") return `${base}\0${target.folder ?? ""}`;
  return base;
}

function targetPathHint(target: FocusedRootTarget): string | null {
  if (target.kind === "terminal") return target.cwd;
  if (target.kind === "file") return target.path;
  return target.folder;
}

/**
 * Locate the live Scratch terminal for the current focused root target (terminal pane, File pane, or empty-tab Space):
 * prefers an exact canonical root known from a prior summon, then falls back to the deepest live Scratch root
 * containing the focused target's path hint (`cwd`, file `path`, or Space `folder`).
 */
export function findCurrentScratchMatch({
  directory,
  focusedRoot,
  knownRoot,
}: {
  readonly directory: TerminalDirectory | undefined;
  readonly focusedRoot: FocusedRootTarget | undefined;
  readonly knownRoot?: { readonly coreId: string; readonly root: string } | null | undefined;
}): ScratchTerminalMatch | undefined {
  if (!directory) return undefined;
  const matchesFocused =
    focusedRoot !== undefined && focusedRoot.environmentId === directory.environmentId;
  const coreId = matchesFocused ? focusedRoot.coreId : knownRoot?.coreId;
  if (!coreId) return undefined;
  const core = directory.cores.find((entry) => entry.coreId === coreId);
  if (!core) return undefined;

  const liveScratches = core.terminals.filter(
    (terminal) => terminal.state === "live" && terminal.scratch !== undefined,
  );
  if (liveScratches.length === 0) return undefined;

  if (knownRoot && knownRoot.coreId === coreId) {
    const normalizedKnown = normalizeRootPath(knownRoot.root);
    const exact = liveScratches.find(
      (terminal) =>
        terminal.scratch !== undefined &&
        normalizeRootPath(terminal.scratch.root) === normalizedKnown,
    );
    if (exact) return { coreId, terminal: exact, coreTerminals: core.terminals };
  }

  const hint = matchesFocused ? targetPathHint(focusedRoot) : null;
  if (hint) {
    let best: DirectoryTerminal | undefined;
    let bestLength = -1;
    for (const terminal of liveScratches) {
      const root = terminal.scratch?.root;
      if (!root || !isPathWithinRoot(hint, root)) continue;
      const normalizedLength = normalizeRootPath(root).length;
      if (normalizedLength > bestLength) {
        best = terminal;
        bestLength = normalizedLength;
      }
    }
    if (best) return { coreId, terminal: best, coreTerminals: core.terminals };
  }

  return undefined;
}

/** Convenience wrapper returning only the matched Scratch terminal record. */
export function findCurrentScratchTerminal(params: {
  readonly directory: TerminalDirectory | undefined;
  readonly focusedRoot: FocusedRootTarget | undefined;
  readonly knownRoot?: { readonly coreId: string; readonly root: string } | null | undefined;
}): DirectoryTerminal | undefined {
  return findCurrentScratchMatch(params)?.terminal;
}
