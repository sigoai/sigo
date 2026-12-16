import type { ExplainerSummary } from "@sigo/explainers/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import { useOwnerExplainers } from "../explainers/owner-explainers.tsx";
import type { PeekTarget } from "./peek/peek-target.ts";
import { usePeekFocusRestore } from "./peek/use-peek-focus-restore.ts";
import { getTerminalPaneTarget } from "./terminal-pane-targets.ts";
import type { useFilePeek } from "./workbench-frame-file-peek-state.ts";
import { useWorkbenchStores, type WorkbenchStores } from "./workbench-stores.tsx";

export function useWorkbenchExplainerPeek({
  chromeStore,
  peekState,
  setPeekState,
  routedPeekLocation,
  explainerScene,
  shownEnvironmentId,
}: Pick<ReturnType<typeof useFilePeek>, "peekState" | "setPeekState"> & {
  chromeStore: WorkbenchStores["chromeStore"];
  routedPeekLocation: string;
  explainerScene: boolean;
  shownEnvironmentId: string;
}) {
  const stores = useWorkbenchStores();
  const explainerAccess = useOwnerExplainers()?.access;
  const [pinnedExplainer, setPinnedExplainer] = useState<{
    target: Extract<PeekTarget, { kind: "explainer" }>;
    scene: string;
    side: "left" | "right";
    lease: NonNullable<typeof explainerAccess>["lease"];
  }>();
  const showPinnedExplainer = Boolean(
    pinnedExplainer &&
    explainerAccess?.enabled &&
    pinnedExplainer.lease === explainerAccess.lease &&
    pinnedExplainer.scene === routedPeekLocation,
  );
  const transientExplainer =
    peekState.target?.kind === "explainer" && peekState.location === routedPeekLocation
      ? peekState.target
      : undefined;
  const explainerTarget =
    explainerScene && explainerAccess?.enabled
      ? (transientExplainer ??
        (showPinnedExplainer && !peekState.target ? pinnedExplainer?.target : undefined))
      : undefined;
  const explainerPinned = Boolean(explainerTarget && !transientExplainer);
  const pinnedSide = explainerPinned ? pinnedExplainer?.side : undefined;
  const explainerFocus = usePeekFocusRestore(
    Boolean(explainerTarget),
    explainerScene && !peekState.target,
  );
  if (pinnedExplainer && pinnedExplainer.lease !== explainerAccess?.lease)
    setPinnedExplainer(undefined);

  function openReadyExplainer(item: ExplainerSummary, reference: TerminalReference) {
    if (
      !explainerScene ||
      !explainerAccess?.enabled ||
      reference.environmentId !== shownEnvironmentId
    )
      return false;
    explainerFocus.rememberFocusTarget(reference);
    setPeekState({
      target: { kind: "explainer", id: item.id, reference },
      location: routedPeekLocation,
      restoreFocus: true,
    });
    return true;
  }

  function closeExplainer(restoreFocus: boolean) {
    explainerFocus.setCloseFocus(restoreFocus, explainerTarget?.reference);
    if (explainerPinned) setPinnedExplainer(undefined);
    else
      setPeekState((current) =>
        current.target?.kind === "explainer" ? { target: null, restoreFocus } : current,
      );
  }

  function pinExplainer() {
    if (!explainerTarget || !explainerAccess?.lease) return;
    const paneId = getTerminalPaneTarget(stores, explainerTarget.reference)?.paneId;
    const pane =
      paneId &&
      stores.attachments.root?.querySelector(
        `[data-layout-pane="${CSS.escape(paneId)}"]:not([hidden])`,
      );
    const terminal = pane ? pane.getBoundingClientRect() : undefined;
    const grid = pane ? pane.closest(".workbench-panes")?.getBoundingClientRect() : undefined;
    const side =
      terminal && grid && terminal.left + terminal.width / 2 > grid.left + grid.width / 2
        ? "left"
        : "right";
    setPinnedExplainer({
      side,
      target: explainerTarget,
      scene: routedPeekLocation,
      lease: explainerAccess.lease,
    });
    setPeekState({ target: null, restoreFocus: false });
  }

  useEffect(() => {
    if (
      peekState.target?.kind === "explainer" &&
      (!explainerScene || peekState.location !== routedPeekLocation || !explainerAccess?.enabled) &&
      chromeStore.getState().peek === peekState
    ) {
      chromeStore.setState({ peek: { target: null, restoreFocus: false } });
    }
  }, [chromeStore, explainerAccess?.enabled, explainerScene, peekState, routedPeekLocation]);

  return { explainerTarget, pinnedSide, openReadyExplainer, closeExplainer, pinExplainer };
}
