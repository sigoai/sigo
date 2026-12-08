import { computeJustWrittenLineRanges, type LineRange } from "@sigo/code-view";
import type { FilesTreeModel } from "@sigo/files/client";
import { formatAgentWritingStatus, type FilesAgentWrite } from "@sigo/files/contract";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { FileReadViewState } from "./file-read-query.ts";
import type { FileStatusStrip } from "./file-view-shared.tsx";

// Live agent-write projection and "just-written lines" tracker for open Peek / File views (ADR-0038, ADR-0039, SIGO-430):
// - Tracks the baseline text before an active agent-write burst and diffs it against each refreshed
//   in-memory read via `@sigo/code-view`'s `computeJustWrittenLineRanges` (jsdiff).
// - Handles both arrival orders (`agentWrites` before `file.read` refetch AND `file.read` finishing
//   briefly before `agentWrites` arrives) without false tinting on non-agent edits.
// - Clears the status strip and line tinting immediately when the server's 4 s mark expires or the file is deleted.

const RECENT_TRANSITION_WINDOW_MS = 2_000;
const EMPTY_RANGES: readonly LineRange[] = [];

export interface LiveFileWriteState {
  readonly key: string;
  readonly currentText: string | null;
  readonly lastTransition: {
    readonly fromText: string;
    readonly toText: string;
    readonly at: number;
  } | null;
  readonly burstBaselineText: string | null;
  readonly agentWrite: FilesAgentWrite | undefined;
  readonly justWrittenRanges: readonly LineRange[];
}

export interface LiveFileWriteReconcileInput {
  readonly key: string;
  readonly text: string | null;
  readonly gone: boolean;
  readonly agentWrite: FilesAgentWrite | undefined;
  readonly nowMs?: number | undefined;
}

export function createLiveFileWriteState(key = ""): LiveFileWriteState {
  return {
    key,
    currentText: null,
    lastTransition: null,
    burstBaselineText: null,
    agentWrite: undefined,
    justWrittenRanges: EMPTY_RANGES,
  };
}

function sameAgentWrite(a: FilesAgentWrite | undefined, b: FilesAgentWrite | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.path === b.path &&
    a.agentName === b.agentName &&
    a.updatedAt === b.updatedAt &&
    a.expiresAt === b.expiresAt
  );
}

function sameRanges(a: readonly LineRange[], b: readonly LineRange[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (!left || !right || left.start !== right.start || left.end !== right.end) return false;
  }
  return true;
}

/** Reconcile the next open-file text and active agent-write mark into deterministic just-written line ranges. */
export function reconcileLiveFileWriteState(
  prev: LiveFileWriteState,
  input: LiveFileWriteReconcileInput,
): LiveFileWriteState {
  const nowMs = input.nowMs ?? Date.now();
  const activeWrite = input.gone ? undefined : input.agentWrite;

  if (prev.key !== input.key) {
    return {
      key: input.key,
      currentText: input.text,
      lastTransition: null,
      burstBaselineText: activeWrite && input.text !== null ? input.text : null,
      agentWrite: activeWrite,
      justWrittenRanges: EMPTY_RANGES,
    };
  }

  if (input.gone || input.text === null) {
    if (
      prev.currentText === input.text &&
      prev.lastTransition === null &&
      prev.burstBaselineText === null &&
      prev.agentWrite === undefined &&
      prev.justWrittenRanges.length === 0
    ) {
      return prev;
    }
    return {
      key: input.key,
      currentText: input.text,
      lastTransition: null,
      burstBaselineText: null,
      agentWrite: undefined,
      justWrittenRanges: EMPTY_RANGES,
    };
  }

  const textChanged = prev.currentText !== null && prev.currentText !== input.text;
  const nextTransition = textChanged
    ? { fromText: prev.currentText, toText: input.text, at: nowMs }
    : prev.lastTransition;

  if (!activeWrite) {
    // When an active agent burst expires, discard its transition so a later unrelated event cannot reuse it.
    const clearedTransition = prev.burstBaselineText !== null ? null : nextTransition;
    if (
      prev.currentText === input.text &&
      prev.lastTransition === clearedTransition &&
      prev.burstBaselineText === null &&
      prev.agentWrite === undefined &&
      prev.justWrittenRanges.length === 0
    ) {
      return prev;
    }
    return {
      key: input.key,
      currentText: input.text,
      lastTransition: clearedTransition,
      burstBaselineText: null,
      agentWrite: undefined,
      justWrittenRanges: EMPTY_RANGES,
    };
  }

  let baseline = prev.burstBaselineText;
  if (baseline === null) {
    if (textChanged && prev.currentText !== null) {
      baseline = prev.currentText;
    } else if (
      prev.lastTransition !== null &&
      prev.lastTransition.toText === input.text &&
      nowMs - prev.lastTransition.at <= RECENT_TRANSITION_WINDOW_MS
    ) {
      baseline = prev.lastTransition.fromText;
    } else {
      baseline = input.text;
    }
  }

  const computed =
    baseline !== input.text ? computeJustWrittenLineRanges(baseline, input.text) : EMPTY_RANGES;
  const nextRanges = sameRanges(prev.justWrittenRanges, computed)
    ? prev.justWrittenRanges
    : computed;

  if (
    prev.currentText === input.text &&
    prev.lastTransition === nextTransition &&
    prev.burstBaselineText === baseline &&
    sameAgentWrite(prev.agentWrite, activeWrite) &&
    prev.justWrittenRanges === nextRanges
  ) {
    return prev;
  }

  return {
    key: input.key,
    currentText: input.text,
    lastTransition: nextTransition,
    burstBaselineText: baseline,
    agentWrite: activeWrite,
    justWrittenRanges: nextRanges,
  };
}

/** Build the FilePeek / FilePane live status strip matching `FilePeek.dc.html` (`peek=file`). */
export function buildAgentWriteStatusStrip(
  agentWrite: FilesAgentWrite | undefined,
  gone: boolean,
): FileStatusStrip | undefined {
  if (!agentWrite || gone) return undefined;
  return {
    live: true,
    text: formatAgentWritingStatus(agentWrite.agentName),
    right: "Updated just now",
  };
}

export interface LiveFileWriteController {
  getSnapshot(): LiveFileWriteState;
  subscribe(listener: () => void): () => void;
  update(input: LiveFileWriteReconcileInput): void;
}

export function createLiveFileWriteController(
  now: () => number = () => Date.now(),
): LiveFileWriteController {
  let state = createLiveFileWriteState();
  const listeners = new Set<() => void>();

  return {
    getSnapshot(): LiveFileWriteState {
      return state;
    },
    subscribe(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(input): void {
      const next = reconcileLiveFileWriteState(state, {
        ...input,
        nowMs: input.nowMs ?? now(),
      });
      if (next === state) return;
      state = next;
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
  };
}

export interface UseLiveFileAgentWriteOptions {
  /** Optional Files tree model; omit in standalone File panes that supply `fallbackAgentWrite` directly from watch events. */
  readonly model?: FilesTreeModel | undefined;
  readonly environmentId: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly readState: FileReadViewState;
  /** Active write from a direct root watch subscription (when Files rail is closed, on another root, or in a File pane). */
  readonly fallbackAgentWrite?: FilesAgentWrite | undefined;
}

export interface LiveFileAgentWriteProjection {
  readonly agentWrite: FilesAgentWrite | undefined;
  readonly statusStrip: FileStatusStrip | undefined;
  readonly justWrittenRanges: readonly LineRange[];
}

/**
 * Subscribe an open Peek / File viewer to live agent-write state and compute just-written line ranges
 * across live refreshes without running `setState` inside effects or mutating refs during render.
 */
export function useLiveFileAgentWrite(
  options: UseLiveFileAgentWriteOptions,
): LiveFileAgentWriteProjection {
  const { model, environmentId, rootHandle, path, readState, fallbackAgentWrite } = options;
  const [controller] = useState<LiveFileWriteController>(() => createLiveFileWriteController());
  const state = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.getSnapshot(),
    () => controller.getSnapshot(),
  );

  const fileKey = `${environmentId}\0${rootHandle}\0${path}`;
  const gone = readState.status === "gone";
  const text =
    (readState.status === "ready" || readState.status === "gone") &&
    readState.document.meta.kind === "text"
      ? (readState.document.text ?? "")
      : null;

  useEffect(() => {
    const sync = (): void => {
      const agentWrite = model?.getAgentWriteForHandle(rootHandle, path) ?? fallbackAgentWrite;
      controller.update({ key: fileKey, text, gone, agentWrite });
    };
    sync();
    return model?.subscribe(sync);
  }, [controller, model, fileKey, rootHandle, path, text, gone, fallbackAgentWrite]);

  const activeForCurrentFile = state.key === fileKey ? state : createLiveFileWriteState(fileKey);
  return {
    agentWrite: activeForCurrentFile.agentWrite,
    statusStrip: buildAgentWriteStatusStrip(activeForCurrentFile.agentWrite, gone),
    justWrittenRanges: activeForCurrentFile.justWrittenRanges,
  };
}
