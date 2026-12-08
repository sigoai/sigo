import type { LineRange } from "@sigo/code-view";
import type { FilesChangeEntry } from "@sigo/files/contract";
import { useEffect, useEffectEvent, useSyncExternalStore, type ReactNode } from "react";

import type { FilePeekTarget } from "./file-peek-state.ts";
import { joinRootAndRelativePath } from "./files-send-to-terminal.ts";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

// Cross-panel coordination for File panes (ADR-0039, SIGO-432):
// - Lets the Files rail and Peek overlay submit `open-file-pane` against the active CoreWorkspace without prop drilling.
// - Lets Markdown links inside a File pane open in the workbench Peek overlay without mutating the File pane.
// - Holds the File pane release gate ahead of upstream `herdr-app` schema coordination.

export interface FilePaneGateEnv {
  readonly DEV?: boolean | undefined;
  readonly VITE_SIGO_TEST_HOOKS?: string | undefined;
  readonly VITE_SIGO_ENABLE_FILE_PANES?: string | undefined;
}

/**
 * Release gate for pinning File panes into shared `herdr-app` LayoutDocument (ADR-0039, SIGO-432):
 * - Production builds default to `false` until upstream `herdr-app` confirms `{ file: { path } }` preservation
 *   (or `VITE_SIGO_ENABLE_FILE_PANES=1` is set).
 * - Local dev (`DEV`) and test builds (`VITE_SIGO_TEST_HOOKS=1`) default to `true` unless `VITE_SIGO_ENABLE_FILE_PANES=0`.
 */
export function isFilePanePinningEnabled(env: FilePaneGateEnv = import.meta.env): boolean {
  if (env.VITE_SIGO_ENABLE_FILE_PANES === "0") return false;
  if (env.VITE_SIGO_ENABLE_FILE_PANES === "1") return true;
  return Boolean(env.DEV) || env.VITE_SIGO_TEST_HOOKS === "1";
}

export interface OpenFilePaneOptions {
  readonly targetPaneId?: string | undefined;
  readonly direction?: "right" | "down" | undefined;
}

export interface OpenFilePaneTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly openFilePane: (absolutePath: string, options?: OpenFilePaneOptions) => Promise<boolean>;
}

export interface FilePaneDiffViewerProps {
  readonly environmentId: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly revision: number;
  readonly change: FilesChangeEntry | undefined;
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
}

export type FilePaneDiffRenderer = (props: FilePaneDiffViewerProps) => ReactNode;

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let openFilePaneTarget: OpenFilePaneTarget | undefined;
let filePeekOpener: ((target: FilePeekTarget) => void) | undefined;

/** Read the currently active CoreWorkspace capable of opening a File pane. */
export function useOpenFilePaneTarget(): OpenFilePaneTarget | undefined {
  return useSyncExternalStore(subscribe, () => openFilePaneTarget);
}

/** Snapshot accessor for event handlers outside React render. */
export function getOpenFilePaneTarget(): OpenFilePaneTarget | undefined {
  return openFilePaneTarget;
}

/** Registered by the active CoreWorkspace so FilesRail / FilePeekOverlay can pin files into the shared layout. */
export function useProvideOpenFilePane(
  place: { readonly environmentId: string; readonly coreId: string } | undefined,
  openFilePane: (absolutePath: string, options?: OpenFilePaneOptions) => Promise<boolean>,
): void {
  const run = useEffectEvent(openFilePane);
  const environmentId = place?.environmentId;
  const coreId = place?.coreId;
  useEffect(() => {
    if (!environmentId || !coreId) return;
    const current: OpenFilePaneTarget = {
      environmentId,
      coreId,
      openFilePane: (absolutePath, options) => run(absolutePath, options),
    };
    openFilePaneTarget = current;
    notify();
    return () => {
      if (openFilePaneTarget !== current) return;
      openFilePaneTarget = undefined;
      notify();
    };
  }, [environmentId, coreId]);
}

/** Registered by WorkbenchFrame so links inside any File pane open in the transient Peek sheet. */
export function useRegisterFilePeekOpener(opener: (target: FilePeekTarget) => void): void {
  const run = useEffectEvent(opener);
  useEffect(() => {
    const wrapped = (target: FilePeekTarget) => run(target);
    filePeekOpener = wrapped;
    return () => {
      if (filePeekOpener === wrapped) {
        filePeekOpener = undefined;
      }
    };
  }, []);
}

/** Open a file in the workbench Peek overlay (used when clicking links inside a File pane). */
export function requestOpenFilePeek(target: FilePeekTarget): boolean {
  if (!filePeekOpener) return false;
  filePeekOpener(target);
  return true;
}

/** Join a canonical root directory path on the target core with a POSIX root-relative path. */
export function joinAbsoluteFilePath(rootPath: string, relativePath: string): string {
  return joinRootAndRelativePath(rootPath, relativePath) ?? rootPath;
}

/** Extract the final path segment (filename) from a POSIX or Windows path. */
export function filePathBasename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts.at(-1) || path;
}
