// In-place workbench presentation (SIGO-290): register window-handoff opens, wait for remote first
// screens or local redraws when needed, then commit selection synchronously and present the stage.
import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { afterPaint } from "./after-paint.ts";
import { tabKey } from "./canvas-stage.ts";
import { layoutQuery } from "./layout-api.ts";
import { containsPane, findPane } from "./layout-tree.tsx";
import { awaitTabRedraw } from "./pane-presize.ts";
import { cancelPaneNavigation } from "./pane-requests.ts";
import { sceneTiming } from "./scene-timing.ts";
import { awaitRemoteTab } from "./use-remote-mounts.ts";
import { focusWhenReady, type WindowWorkbenchTarget } from "./window-scene.ts";
import { firstPane, spaceEntryTab } from "./workbench-area-frame.tsx";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";
import { visiblePanel } from "./workbench-navigation-actions.tsx";
import type { PresentResult } from "./workbench-selection.ts";

export function useWorkbenchPresentation(scene: WorkbenchScene) {
  const {
    core,
    workbenchActive,
    spaceId,
    environmentId,
    windowRole,
    client,
    stores,
    windowScene,
    presented,
    setPresented,
    coreLink,
    layout,
    cache,
    selection,
    select,
    setZoom,
    focusedPane,
    focusPane,
    spaces,
    space,
    tab,
    layoutUnavailable,
    focused,
    stage,
    committingRef,
    remoteMounts,
  } = scene;
  /** Wait has settled (remote first screen arrived, or local terminal finished redrawing at the new size / hit timeout, SIGO-299) and we are switching on this frame: do not wait again. */
  const waitSettledRef = useRef(false);
  const presentFocusRef = useRef<
    { spaceId: string; tabId: string | undefined; focus: "output" | undefined } | undefined
  >(undefined);
  const presentTarget = useEffectEvent(
    (
      target: WindowWorkbenchTarget,
      focus: "output" | undefined,
      signal: AbortSignal,
    ): PresentResult => {
      if (target.environmentId !== environmentId || target.coreId !== core.coreId) return "pending";
      if (
        layoutUnavailable ||
        coreLink.lost ||
        (core.machine && core.machine.state !== "connected")
      )
        return { failure: "Workbench connection lost. Reconnect and try again." };
      if (!layout.data) return "pending";
      // Layout cache is already newer than this render frame (written synchronously when creating a Space or terminal): wait for re-render and try again via offer.
      const cached = cache.getQueryData(layoutQuery(client, core.coreId).queryKey);
      const gone =
        cached && cached !== layout.data
          ? ("pending" as const)
          : { failure: "Target Space, tab, or pane was removed. Please try again." };
      const nextSpace = spaces.find(({ id }) => id === target.spaceId);
      if (!nextSpace) return gone;
      const nextTab = target.tabId
        ? nextSpace.tabs.find(({ id }) => id === target.tabId)
        : nextSpace.id === space?.id
          ? tab
          : spaceEntryTab(nextSpace, selection.remembered);
      if (target.tabId && !nextTab) return gone;
      if (target.paneId && !(nextTab && containsPane(nextTab.root, target.paneId))) return gone;
      // Once ready, resume the original window handoff intent (now ready, so in-place presentation switches on this frame and preserves caller callbacks such as Inbox read-on-open).
      const openWhenReady = () => {
        waitSettledRef.current = true;
        try {
          windowScene.resume(environmentId, core.coreId);
        } finally {
          waitSettledRef.current = false;
        }
      };
      // While waiting, keep screen, selection, and URL on the current scene (switching Tabs within the same Space would switch Tab selection as soon as URL changes), then switch together once ready.
      const waitStage = stage;
      // Focused Pane of the new scene (matching render-time selection): Inbox rows highlight against it on this frame, and it is the
      // one Pane whose keyboard focus claims the grid (the switch is user attention only for it).
      const nextPane =
        nextTab &&
        (target.paneId ??
          (focusedPane && containsPane(nextTab.root, focusedPane)
            ? focusedPane
            : firstPane(nextTab.root)));
      // Remote Computer (SIGO-293): if any terminal in the target Tab lacks its first screen, mount ahead while keeping the old screen in main, then switch on the frame the first screen arrives.
      if (
        remoteMounts &&
        !waitSettledRef.current &&
        awaitRemoteTab(stores, environmentId, core.coreId, nextTab?.root, openWhenReady, signal)
      )
        return "waiting";
      // Local Computer (SIGO-299 fallback): when a terminal in the target Tab does not yet have the Pane's PTY size (reclaimed by another client or just mounted before reservation),
      // resize to the Pane's size first while keeping main and sidebar on the old screen, then switch on the frame redraw completes (<= 150 ms) so main updates only once.
      if (
        !remoteMounts &&
        !waitSettledRef.current &&
        workbenchActive &&
        waitStage &&
        nextTab &&
        (windowRole !== "active" || nextSpace.id !== space?.id || nextTab.id !== tab?.id) &&
        awaitTabRedraw(
          stores,
          (signal) => waitStage.prepare(tabKey(nextSpace.id, nextTab.id), signal, nextPane),
          openWhenReady,
        )
      )
        return "holding";
      const nextNode = nextTab && nextPane ? findPane(nextTab.root, nextPane) : undefined;
      // Commit synchronously inside the input handler (ADR-0049 decision 1): only the shown Tab has DOM, so the target Tab's thin cards
      // mount and adopt their runtime sessions in this task, and the stage draws the complete new scene before the next frame;
      // sidebar, Tab bar, canvas, and keyboard focus land on the same display frame.
      const commit = () => {
        windowScene.selection.choose({
          environmentId,
          coreId: core.coreId,
          spaceId: nextSpace.id,
          tabId: nextTab?.id,
          terminal: nextNode?.type === "block" ? nextNode.content?.terminal : undefined,
        });
        setPresented(nextSpace.id);
        if (nextTab) select({ spaceId: nextSpace.id, tabId: nextTab.id });
        if (!!target.paneId || nextSpace.id !== space?.id || nextTab?.id !== tab?.id)
          setZoom(undefined);
        if (target.paneId) focusPane(target.paneId);
      };
      // Queue the focus handoff before committingRef: the synchronous commit runs the layout effect that consumes it.
      presentFocusRef.current = { spaceId: nextSpace.id, tabId: nextTab?.id, focus };
      if (committingRef.current) commit();
      else flushSync(commit);
      stage?.present(nextTab ? tabKey(nextSpace.id, nextTab.id) : undefined);
      return { ...target, ...(nextTab && { tabId: nextTab.id }) };
    },
  );
  useLayoutEffect(
    () =>
      windowScene.selection.register(environmentId, core.coreId, (target, focus, signal) =>
        presentTarget(target, focus, signal),
      ),
    [environmentId, core.coreId, windowScene],
  );
  // Pending open intent for this workbench (just mounted, layout just loaded, or connection recovered): try again.
  const presentable = !!layout.data && !layoutUnavailable && !coreLink.lost;
  useLayoutEffect(() => {
    committingRef.current = true;
    try {
      windowScene.offer(environmentId, core.coreId);
    } finally {
      committingRef.current = false;
    }
  }, [windowScene, environmentId, core.coreId, presentable, layout.data, committingRef]);
  // URL changed outside in-place presentation (redirect, back/forward landing elsewhere): yield selection to the URL when this workbench is active.
  const routedSpace = useRef(spaceId);
  useLayoutEffect(() => {
    if (routedSpace.current === spaceId) return;
    routedSpace.current = spaceId;
    const choice = windowScene.selection.choice();
    // Clearing selection restores `presented` to the URL via the subscription above.
    if (
      choice !== undefined &&
      choice.environmentId === environmentId &&
      choice.coreId === core.coreId &&
      spaceId !== undefined &&
      presented !== spaceId &&
      !windowScene.selection.navigating
    )
      windowScene.selection.clear();
  }, [spaceId, presented, windowScene, environmentId, core.coreId]);
  // Hand focus to the new scene's focused Pane after in-place presentation (consistent with post-handoff publish).
  useLayoutEffect(() => {
    const wanted = presentFocusRef.current;
    if (!wanted || wanted.spaceId !== space?.id || wanted.tabId !== tab?.id) return;
    presentFocusRef.current = undefined;
    if (!tab) return;
    const spaceKey = space.id;
    const tabKeyId = tab.id;
    // Switch timestamps for test builds: new scene commits on this frame (published / live) and becomes interactive after paint (interactive).
    const committed = document.querySelector(
      `.workbench-tree[data-scene-space="${CSS.escape(spaceKey)}"][data-scene-tab="${CSS.escape(tabKeyId)}"]`,
    );
    sceneTiming(committed, "published");
    sceneTiming(committed, "live");
    afterPaint(() => sceneTiming(committed, "interactive"));
    focusWhenReady(() => visiblePanel(spaceKey, tabKeyId), wanted.focus);
  });
  useLayoutEffect(() => {
    if (windowRole === "active") cancelPaneNavigation(stores, focused);
  }, [focused, windowRole, stores]);
}
