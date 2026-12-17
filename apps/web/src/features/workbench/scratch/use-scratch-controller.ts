import {
  sameTerminalReference,
  type ScratchSummonReceipt,
  type ScratchSummonTarget,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { computerClient, removeScratch, summonScratch } from "../../environment/environment-api.ts";
import {
  focusedRootKey,
  toRootTargetPayload,
  useEffectiveFocusedRoot,
  type FocusedRootTarget,
} from "../focused-root.ts";
import { usePeekFocusRestore } from "../peek/use-peek-focus-restore.ts";
import { useShortcut } from "../shortcuts.ts";
import { useWorkbench } from "../workbench-context.ts";
import { INITIAL_SCRATCH_STATE, type ScratchSession, type ScratchState } from "./scratch-state.ts";

export interface ScratchControllerOptions {
  readonly shownEnvironmentId: string;
  readonly directoryOffline: boolean;
  readonly disabled: boolean;
}

export interface ScratchController {
  readonly state: ScratchState;
  readonly open: () => void;
  readonly close: (restoreFocus?: boolean) => void;
  readonly handleExited: (reference: TerminalReference) => void;
  /** Stop reusing a terminal that left Scratch (Open as pane), so the next open waits for a fresh summon. */
  readonly forget: (reference: TerminalReference) => void;
  readonly toggle: () => void;
  readonly toggleZoom: () => void;
  readonly retry: () => void;
  readonly canSummon: boolean;
}

function targetEnvironmentId(target: ScratchSummonTarget): string {
  return target.kind === "terminal" ? target.reference.environmentId : target.environmentId;
}

function beginSummonState(
  current: ScratchState,
  envId: string,
  preserveSession: boolean,
  remembered: ScratchSession | null,
): ScratchState {
  if (preserveSession && current.open && current.session) {
    return { ...current, environmentId: envId, loading: false, error: null };
  }
  // Reopening the root it last showed mounts that Scratch at once while summon confirms it in the background,
  // so a reopen skips the summon round trip; a different receipt swaps the session in.
  return {
    open: true,
    zoomed: false,
    environmentId: envId,
    loading: true,
    session: remembered,
    error: null,
  };
}

function applySummonReceipt(current: ScratchState, receipt: ScratchSummonReceipt): ScratchState {
  if (!current.open) return current;
  if (
    current.session &&
    sameTerminalReference(current.session.reference, receipt.reference) &&
    current.session.root === receipt.root &&
    current.session.name === receipt.name
  ) {
    return current.loading || current.error ? { ...current, loading: false, error: null } : current;
  }
  return {
    open: true,
    zoomed: current.zoomed,
    environmentId: receipt.reference.environmentId,
    loading: false,
    session: {
      reference: receipt.reference,
      root: receipt.root,
      name: receipt.name,
    },
    error: null,
  };
}

function applySummonError(current: ScratchState, error: unknown): ScratchState {
  if (!current.open) return current;
  const message =
    error instanceof Error && error.message ? error.message : "Could not open Scratch.";
  return { ...current, loading: false, session: null, error: message };
}

function rootTrackingKey(root: FocusedRootTarget | undefined): string | null {
  if (!root) return null;
  const base = focusedRootKey(root);
  if (!base) return null;
  if (root.kind === "terminal") return `${base}:${root.cwd ?? ""}`;
  if (root.kind === "space") return `${base}:${root.folder ?? ""}`;
  return base;
}

/**
 * Orchestrates the workbench Scratch terminal lifecycle (Decision 0113, SIGO-606):
 * summons/reuses the per-root Scratch terminal on demand, follows focused root changes across
 * terminal panes, File panes, and empty-tab Spaces while open, restores focus on hide, and
 * registers the `toggle-scratch` workbench shortcut.
 */
export function useScratchController({
  shownEnvironmentId,
  directoryOffline,
  disabled,
}: ScratchControllerOptions): ScratchController {
  const workbench = useWorkbench();
  const effectiveRoot = useEffectiveFocusedRoot();
  const [state, setState] = useState<ScratchState>(INITIAL_SCRATCH_STATE);
  const [restoreFocusOnClose, setRestoreFocusOnClose] = useState(true);
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastTargetRef = useRef<ScratchSummonTarget | null>(null);
  const activeTargetKeyRef = useRef<string | null>(null);
  const lastRemovedKeyRef = useRef<string | null>(null);
  const rememberedRef = useRef<{ readonly key: string; readonly session: ScratchSession } | null>(
    null,
  );

  const visible = state.open && state.environmentId === shownEnvironmentId && !disabled;
  const focusRestore = usePeekFocusRestore(visible, restoreFocusOnClose);

  // Close Scratch if the user switches computers or navigates away to a non-workbench view.
  if (state.open && !visible) {
    setRestoreFocusOnClose(false);
    setState(INITIAL_SCRATCH_STATE);
  }

  useEffect(() => {
    if (!visible) {
      abortRef.current?.abort();
      abortRef.current = null;
      requestIdRef.current += 1;
      activeTargetKeyRef.current = null;
    }
  }, [visible]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const activeRoot =
    !disabled &&
    !directoryOffline &&
    effectiveRoot &&
    effectiveRoot.environmentId === shownEnvironmentId
      ? effectiveRoot
      : undefined;
  const summonTarget: ScratchSummonTarget | null = activeRoot
    ? toRootTargetPayload(activeRoot)
    : null;
  const targetKey = rootTrackingKey(activeRoot);

  function rememberCurrentFocusTarget(root: FocusedRootTarget | undefined): void {
    if (!root) {
      focusRestore.rememberFocusTarget(undefined);
      return;
    }
    if (root.kind === "terminal") {
      focusRestore.rememberFocusTarget({
        environmentId: root.environmentId,
        coreId: root.coreId,
        terminalId: root.address,
        paneId: root.paneId,
      });
      return;
    }
    if (root.kind === "file" && root.paneId) {
      focusRestore.rememberFocusTarget({ paneId: root.paneId });
      return;
    }
    focusRestore.rememberFocusTarget(undefined);
  }

  function startSummon(
    target: ScratchSummonTarget,
    options: { readonly preserveSession: boolean; readonly key?: string | null },
  ): void {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestId = ++requestIdRef.current;
    lastTargetRef.current = target;
    lastRemovedKeyRef.current = null;
    if (options.key !== undefined) activeTargetKeyRef.current = options.key;
    const envId = targetEnvironmentId(target);
    const remembered = rememberedRef.current;
    const reuse =
      remembered &&
      options.key &&
      remembered.key === options.key &&
      remembered.session.reference.environmentId === envId
        ? remembered.session
        : null;

    setState((current) => beginSummonState(current, envId, options.preserveSession, reuse));

    const targetClient = computerClient(workbench, envId);
    const key = options.key;
    void summonScratch(targetClient, target, controller.signal).then(
      (receipt) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) return;
        if (key) {
          rememberedRef.current = {
            key,
            session: { reference: receipt.reference, root: receipt.root, name: receipt.name },
          };
        }
        setState((current) => applySummonReceipt(current, receipt));
      },
      (error: unknown) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) return;
        rememberedRef.current = null;
        setState((current) => applySummonError(current, error));
      },
    );
  }

  // While Scratch is open, focusing a pane or tab in another Files root automatically re-summons
  // and switches the sheet to that root's Scratch (Decision 0113, SIGO-606).
  const followFocusedRoot = useEffectEvent(() => {
    if (!summonTarget || !targetKey) return;
    if (activeTargetKeyRef.current === targetKey) return;
    rememberCurrentFocusTarget(activeRoot);
    startSummon(summonTarget, { preserveSession: true, key: targetKey });
  });

  useEffect(() => {
    if (!visible || !targetKey) return;
    followFocusedRoot();
  }, [visible, targetKey]);

  function open(): void {
    if (!summonTarget) return;
    if (!visible) rememberCurrentFocusTarget(activeRoot);
    setRestoreFocusOnClose(true);
    startSummon(summonTarget, { preserveSession: false, key: targetKey });
  }

  function close(restoreFocus = true): void {
    abortRef.current?.abort();
    abortRef.current = null;
    requestIdRef.current += 1;
    activeTargetKeyRef.current = null;
    setRestoreFocusOnClose(restoreFocus);
    setState(INITIAL_SCRATCH_STATE);
  }

  function forget(reference: TerminalReference): void {
    if (
      rememberedRef.current &&
      sameTerminalReference(rememberedRef.current.session.reference, reference)
    ) {
      rememberedRef.current = null;
    }
  }

  function handleExited(reference: TerminalReference): void {
    forget(reference);
    if (state.open && state.session && sameTerminalReference(state.session.reference, reference)) {
      close(true);
    }
    const key = JSON.stringify([reference.environmentId, reference.coreId, reference.terminalId]);
    if (lastRemovedKeyRef.current === key) return;
    lastRemovedKeyRef.current = key;
    const targetClient = computerClient(workbench, reference.environmentId);
    void removeScratch(targetClient, reference).catch(() => {
      // Best-effort cleanup: summon also removes finished Scratch records if this request fails or races.
    });
  }

  function toggle(): void {
    if (visible) close(true);
    else open();
  }

  function toggleZoom(): void {
    setState((current) => (current.open ? { ...current, zoomed: !current.zoomed } : current));
  }

  function retry(): void {
    const target = summonTarget ?? lastTargetRef.current;
    if (!target) return;
    startSummon(target, { preserveSession: false, key: targetKey });
  }

  useShortcut("toggle-scratch", toggle, {
    available: visible || summonTarget !== null,
  });

  return {
    state,
    open,
    close,
    handleExited,
    forget,
    toggle,
    toggleZoom,
    retry,
    canSummon: summonTarget !== null,
  };
}
