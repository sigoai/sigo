import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";

import { computerClient } from "../environment/environment-api.ts";
import { reconnectEnvironmentProjection } from "../environment/environment-projection.ts";
import { environmentQuery } from "../environment/use-environment.ts";
import {
  sameTarget,
  sceneLink,
  useWindowScene,
  type WindowSceneHandoff,
  type WindowSceneIntent,
  type WindowSceneTarget,
} from "./window-scene.ts";
import { useWorkbench } from "./workbench-context.ts";
import { workbenchLink } from "./workbench-links.ts";
import { workbenchPosition } from "./workbench-position.ts";
import { useWorkbenchStores, type WorkbenchStores } from "./workbench-stores.tsx";

/** Let the browser handle modified clicks and middle-clicks to preserve copy and new-window behavior. */
export function opensHere(event: MouseEvent) {
  return !(
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  );
}

/** All entry points update the URL only after the full scene is published. Tabs in the same Space go into history.state so shared links still point to the Space. */
export function useSceneNavigation() {
  const router = useRouter();
  return async (target: WindowSceneTarget, replace = false, retainEmptyCore = false) => {
    const location = router.history.location;
    const link =
      target.kind === "empty" && retainEmptyCore
        ? workbenchLink(target.environmentId, { core: target.coreId })
        : sceneLink(target);
    const tabId = target.kind === "workbench" ? target.tabId : undefined;
    if (
      router.buildLocation(link).href !== location.href ||
      (tabId && tabId !== location.state.tabId)
    )
      await router.navigate({ ...link, replace });
  };
}

/** Keep the live view when reselecting the foreground target; cancel any other in-flight transition. */
export function keepDisplayedScene(
  stores: WorkbenchStores,
  scene: WindowSceneHandoff,
  target: WindowSceneTarget,
) {
  const { phase, request } = scene.snapshot();
  const displayed = scene.displayed();
  const current = workbenchPosition(stores);
  const alreadyShown =
    target.kind === "workbench"
      ? current?.environmentId === target.environmentId &&
        current.coreId === target.coreId &&
        current.spaceId === target.spaceId &&
        (!target.tabId || current.tabId === target.tabId) &&
        (!target.paneId || (!current.expanded && current.paneId === target.paneId))
      : !!displayed && sameTarget(displayed, target);
  if (alreadyShown && (phase === "opening" || phase === "holding" || phase === "failed")) {
    scene.cancel();
    request?.intent.restoreAddress?.();
  }
  return alreadyShown;
}

export function useOpenScene() {
  const stores = useWorkbenchStores();
  const scene = useWindowScene();
  const navigate = useSceneNavigation();
  const workbench = useWorkbench();
  const cache = useQueryClient();
  return (target: WindowSceneTarget, onOpen?: () => void, focus?: WindowSceneIntent["focus"]) => {
    if (keepDisplayedScene(stores, scene, target)) {
      onOpen?.();
      return;
    }
    void scene.open({
      ...(focus && { focus }),
      choice: target,
      resolve(_signal, retry) {
        if (!retry) return target;
        const client = computerClient(workbench, target.environmentId);
        return reconnectEnvironmentProjection(client, { force: true }).then(() =>
          cache
            .fetchQuery(environmentQuery(client, workbench.host, "terminals"))
            .then(() => target),
        );
      },
      async navigate(target) {
        await navigate(target);
        onOpen?.();
      },
    });
  };
}
