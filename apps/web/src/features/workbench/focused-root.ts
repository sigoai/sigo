import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

import { useFocusedTerminal, type FocusedTerminal } from "./focused-terminal.ts";

// Shared focused-root context for the active workbench (SIGO-606):
// both Files rail and Scratch terminal subscribe to this single source of truth so they always
// agree on the exact same root across terminal panes, File panes, Peek overlays (which leave
// the underlying pane untouched), and empty tabs / Spaces (Space repository fallback).
// Scratch itself never publishes to this store.

export type FocusedRootTarget =
  | {
      readonly kind: "terminal";
      readonly environmentId: string;
      readonly coreId: string;
      readonly address: string;
      readonly cwd: string | null;
      readonly paneId?: string | undefined;
    }
  | {
      readonly kind: "file";
      readonly environmentId: string;
      readonly coreId: string;
      readonly path: string;
      readonly paneId?: string | undefined;
    }
  | {
      readonly kind: "space";
      readonly environmentId: string;
      readonly coreId: string;
      readonly spaceId: string;
      readonly folder: string | null;
    };

const focusedRootStore = createStore<{ readonly target: FocusedRootTarget | undefined }>(() => ({
  target: undefined,
}));

/** Stable identity key for a focused root target (excluding mutable cwd/folder hints). */
export function focusedRootKey(target: FocusedRootTarget | undefined): string | undefined {
  if (!target) return undefined;
  if (target.kind === "terminal") {
    return `terminal:${target.environmentId}:${target.coreId}:${target.address}`;
  }
  if (target.kind === "file") {
    return `file:${target.environmentId}:${target.coreId}:${target.path}`;
  }
  return `space:${target.environmentId}:${target.coreId}:${target.spaceId}`;
}

export function sameFocusedRoot(
  left: FocusedRootTarget | undefined,
  right: FocusedRootTarget | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;
  if (left.environmentId !== right.environmentId || left.coreId !== right.coreId) return false;
  if (left.kind === "terminal" && right.kind === "terminal") {
    return left.address === right.address && left.cwd === right.cwd && left.paneId === right.paneId;
  }
  if (left.kind === "file" && right.kind === "file") {
    return left.path === right.path && left.paneId === right.paneId;
  }
  if (left.kind === "space" && right.kind === "space") {
    return left.spaceId === right.spaceId && left.folder === right.folder;
  }
  return false;
}

/** Register or clear the currently focused root target from the active workbench layout. */
export function publishFocusedRoot(next: FocusedRootTarget | undefined): void {
  if (sameFocusedRoot(focusedRootStore.getState().target, next)) return;
  focusedRootStore.setState({ target: next });
}

/** Clear only the entry published by the caller (avoid clobbering a newly focused target). */
export function clearFocusedRoot(match: FocusedRootTarget): void {
  if (focusedRootKey(focusedRootStore.getState().target) === focusedRootKey(match)) {
    publishFocusedRoot(undefined);
  }
}

/** Read the current focused root target imperatively. */
export function getFocusedRoot(): FocusedRootTarget | undefined {
  return focusedRootStore.getState().target;
}

/** Subscribe to the current focused root target shared by Files rail and Scratch terminal. */
export function useFocusedRoot(): FocusedRootTarget | undefined {
  return useStore(focusedRootStore, ({ target }) => target);
}

/**
 * Resolve the effective focused root target by preferring `focusedRoot` (which tracks terminal panes,
 * File panes, and empty-tab Spaces) and falling back to `focusedTerminal` for single-terminal views.
 */
export function resolveEffectiveFocusedRoot(
  focusedRoot: FocusedRootTarget | undefined,
  focusedTerminal: FocusedTerminal | undefined,
): FocusedRootTarget | undefined {
  if (focusedRoot) return focusedRoot;
  if (!focusedTerminal) return undefined;
  return {
    kind: "terminal",
    environmentId: focusedTerminal.environmentId,
    coreId: focusedTerminal.coreId,
    address: focusedTerminal.address,
    cwd: focusedTerminal.cwd,
    ...(focusedTerminal.paneId !== undefined && { paneId: focusedTerminal.paneId }),
  };
}

/** Subscribe to the effective focused root shared by Files rail, Scratch controller, and Scratch entry. */
export function useEffectiveFocusedRoot(): FocusedRootTarget | undefined {
  const focusedRoot = useFocusedRoot();
  const focusedTerminal = useFocusedTerminal();
  return resolveEffectiveFocusedRoot(focusedRoot, focusedTerminal);
}

/** Wire-compatible root target payload shared by `FilesFocusedRootTarget` and `ScratchSummonTarget`. */
export type RootTargetPayload =
  | {
      readonly kind: "terminal";
      readonly reference: {
        readonly environmentId: string;
        readonly coreId: string;
        readonly terminalId: string;
      };
    }
  | {
      readonly kind: "file";
      readonly environmentId: string;
      readonly coreId: string;
      readonly path: string;
    }
  | {
      readonly kind: "space";
      readonly environmentId: string;
      readonly coreId: string;
      readonly spaceId: string;
    };

/** Map a `FocusedRootTarget` to the wire target union accepted by Files channel and Scratch summon APIs. */
export function toRootTargetPayload(root: FocusedRootTarget): RootTargetPayload {
  if (root.kind === "terminal") {
    return {
      kind: "terminal",
      reference: {
        environmentId: root.environmentId,
        coreId: root.coreId,
        terminalId: root.address,
      },
    };
  }
  if (root.kind === "file") {
    return {
      kind: "file",
      environmentId: root.environmentId,
      coreId: root.coreId,
      path: root.path,
    };
  }
  return {
    kind: "space",
    environmentId: root.environmentId,
    coreId: root.coreId,
    spaceId: root.spaceId,
  };
}
