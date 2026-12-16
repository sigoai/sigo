import { isRelayId } from "@sigo/relay/contract";
import { useRouter, type RouterHistory } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";

import type { RouterContext, createAppRouter } from "../../router.tsx";
import { selectedService } from "../account/service-choice.ts";
import { reconnectEnvironmentProjection } from "../environment/environment-projection.ts";
import { environmentQuery } from "../environment/use-environment.ts";
import { TERMINAL_ROUTE } from "../terminals/terminal-links.ts";
import { computerSpaces } from "./computer-spaces.ts";
import { layoutQuery } from "./layout-api.ts";
import { defaultSpaceSelection } from "./space-selection.ts";
import { sameTarget, sceneLink, type WindowSceneTarget } from "./window-scene.ts";
import { workbenchForRoute } from "./workbench-context.ts";
import { searchId, workbenchSearchSchema } from "./workbench-links.ts";
import { subscribeWorkbenchPosition, workbenchPosition } from "./workbench-position.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

type Location = RouterHistory["location"];

function readAddress(router: ReturnType<typeof createAppRouter>, location: Location) {
  const parsed = router.parseLocation(location);
  const [, params, leaf] = router.getMatchedRoutes(parsed.pathname);
  const { environmentId } = params;
  if (!environmentId || !isRelayId(environmentId)) return;
  let target: WindowSceneTarget | undefined;
  const { core, space } = workbenchSearchSchema.parse(parsed.search);
  const tabId = searchId.parse(location.state.tabId);
  if (leaf?.id === "/computers/$environmentId") {
    if (space && core)
      target = {
        kind: "workbench",
        environmentId,
        coreId: core,
        spaceId: space,
        ...(tabId && { tabId }),
      };
  } else if (leaf?.id !== TERMINAL_ROUTE) return;
  const service = selectedService(parsed.search);
  return {
    environmentId,
    service,
    core,
    target,
    tabId,
    settings: parsed.search.settings,
    legacy: leaf?.id === TERMINAL_ROUTE,
  };
}

/** A Space link may specify only a computer. Pick the default Space using the same projection order as the sidebar. */
async function resolveAddress(
  context: RouterContext,
  address: NonNullable<ReturnType<typeof readAddress>>,
  signal: AbortSignal,
  retry: boolean,
) {
  const { environmentId, service, target } = address;
  const workbench = workbenchForRoute(context, service, environmentId);
  if (!workbench) throw new Error("Target computer not found.");
  const cache = context.queryClient;
  const query = environmentQuery(workbench.client, workbench.host, "terminals");
  if (retry) {
    await reconnectEnvironmentProjection(workbench.client, { force: true });
    await cache.fetchQuery(query);
  }
  signal.throwIfAborted();
  if (target) return target;
  const environment = await cache.ensureQueryData(query);
  if (environment.kind !== "directory") throw new Error("Cannot access target computer.");
  const core =
    environment.directory.cores.find(({ coreId }) => coreId === address.core) ??
    environment.directory.cores[0];
  if (!core) throw new Error("Target computer has no core yet.");
  const layout = await cache.ensureQueryData(layoutQuery(workbench.client, core.coreId));
  signal.throwIfAborted();
  const space = defaultSpaceSelection(computerSpaces([core], [layout]), core.coreId);
  // A workbench without Spaces still has a canonical empty scene.
  if (!space) return { kind: "empty", environmentId, coreId: core.coreId } as const;
  return {
    kind: "workbench",
    environmentId,
    ...space,
    ...(address.tabId && { tabId: address.tabId }),
  } as const;
}

function sameAddress(left: Location, right: Location) {
  return left.href === right.href && left.state.tabId === right.state.tabId;
}

/** history receives browser events before route components; freeze the old scene in this call stack so a later POP can immediately cancel an earlier one. */
export function useWindowHistory(stores: WorkbenchStores) {
  const { scene } = stores;
  const router = useRouter();
  const [initial, setInitial] = useState(
    () => readAddress(router, router.history.location)?.target,
  );
  const pendingRestore = useRef<WindowSceneTarget>(undefined);
  useLayoutEffect(() => {
    // Start may replace the SPA's initial history entry during hydration. Restore the Desktop tab
    // when the canonical Workbench route mounts, before subscribing to later navigations.
    const location = router.history.location;
    const restoredTab = searchId.parse(router.options.context.host?.updates?.resumeTab?.());
    const target = restoredTab ? readAddress(router, location)?.target : undefined;
    if (restoredTab && target?.kind === "workbench") {
      router.history.replace(location.href, { ...location.state, tabId: restoredTab });
      pendingRestore.current = { ...target, tabId: restoredTab };
    }
    let mounted = true;
    const pending = pendingRestore.current;
    if (pending) {
      // History flushes its queued replace before this callback. Keep the native entry through
      // effect replay, where the replacement has started and the one-use bridge has been read.
      queueMicrotask(() => {
        if (!mounted) return;
        pendingRestore.current = undefined;
        if (router.history.location.href === location.href) setInitial(pending);
      });
    }
    let committed = router.history.location;
    let restoring = false;
    const stop = router.history.subscribe(({ location, action }) => {
      const previous = readAddress(router, committed);
      const next = readAddress(router, location);
      if (restoring) return;
      const { phase, request } = scene.snapshot();
      const opening = request?.target;
      const displayed = scene.displayed();
      // Address written by the handoff itself, including opens from a Bot conversation.
      if (
        action.type === "PUSH" &&
        next &&
        !next.legacy &&
        ((phase === "idle" &&
          displayed &&
          router.buildLocation(sceneLink(displayed)).href === location.href) ||
          (opening?.kind === "empty" &&
            opening.environmentId === next.environmentId &&
            opening.coreId === next.core &&
            !next.target))
      ) {
        committed = location;
        return;
      }
      if (!previous || !next || previous.service?.origin !== next.service?.origin) {
        scene.reset();
        if (!next) scene.selection.clear();
        committed = location;
        return;
      }
      if (next.legacy || previous.legacy) {
        // The nested route consumes its intent; remember the entry here without treating it as a scene.
        if (next.legacy && committed.pathname !== location.pathname) {
          scene.reset();
          scene.selection.clear();
        }
        // A workbench with no Spaces commits its replacement URL before publishing the scene.
        const consumingEmptyEntry =
          action.type === "REPLACE" &&
          phase === "opening" &&
          opening?.kind === "empty" &&
          opening.environmentId === next.environmentId &&
          opening.coreId === next.core &&
          !next.target;
        if (
          !next.legacy &&
          !consumingEmptyEntry &&
          !(phase === "idle" && action.type === "REPLACE")
        )
          scene.cancel();
        committed = location;
        return;
      }
      const target = next.target;
      // Opening or closing Settings only toggles an overlay; returning to a source URL left mid-preparation also needs no resampling.
      const samePlace =
        previous.environmentId === next.environmentId &&
        previous.core === next.core &&
        (previous.target && target
          ? sameTarget(previous.target, target)
          : previous.target === target);
      if (
        samePlace &&
        (phase !== "idle" ||
          previous.settings !== next.settings ||
          !displayed ||
          !target ||
          sameTarget(displayed, target))
      ) {
        if (
          previous.settings === next.settings &&
          (phase === "opening" || phase === "holding" || phase === "failed")
        )
          scene.cancel();
        committed = location;
        return;
      }
      const position = workbenchPosition(stores);
      if (
        action.type === "REPLACE" &&
        committed.href === location.href &&
        !committed.state.tabId &&
        location.state.tabId === position?.tabId
      ) {
        committed = location;
        return;
      }
      const source =
        displayed ??
        (position
          ? {
              kind: "workbench" as const,
              environmentId: position.environmentId,
              coreId: position.coreId,
              spaceId: position.spaceId,
              tabId: position.tabId,
            }
          : undefined);
      // Initial authorization, missing Spaces, and broken links have no published scene; a broken URL cannot serve as a preserved source.
      if (!source) {
        scene.reset();
        committed = location;
        return;
      }
      const restore = (address: Location) => {
        if (sameAddress(router.history.location, address)) return;
        restoring = true;
        try {
          router.history.replace(address.href, address.state);
        } finally {
          restoring = false;
        }
      };
      const sourceAddress = committed;
      void scene.open({
        resolve: (signal, retry) =>
          retry || !target ? resolveAddress(router.options.context, next, signal, retry) : target,
        async navigate(published) {
          restore(
            published.kind === "workbench" && published.tabId
              ? { ...location, state: { ...location.state, tabId: published.tabId } }
              : location,
          );
          committed = router.history.location;
        },
        restoreAddress() {
          restore(sourceAddress);
          committed = router.history.location;
        },
      });
    });
    return () => {
      mounted = false;
      stop();
      scene.reset();
    };
  }, [router, scene, stores]);
  useLayoutEffect(() => {
    function rememberTab() {
      const position = workbenchPosition(stores);
      if (!position || scene.snapshot().phase !== "idle") return;
      const location = router.history.location;
      const address = readAddress(router, location);
      if (
        location.state.tabId ||
        address?.legacy ||
        address?.environmentId !== position.environmentId ||
        (address.target &&
          (address.target.kind !== "workbench" ||
            address.target.spaceId !== position.spaceId ||
            address.target.coreId !== position.coreId))
      )
        return;
      // Record the displayed tab on first visit to a shared link so navigating back to this history entry restores the same tab.
      router.history.replace(location.href, { ...location.state, tabId: position.tabId });
    }
    rememberTab();
    return subscribeWorkbenchPosition(stores, rememberTab);
  }, [router, scene, stores]);
  return initial;
}
