import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useMatch, useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef } from "react";

import { botFromParams, BOT_ROUTE } from "../bots/bot-links.ts";
import { reconnectEnvironmentProjection } from "../environment/environment-projection.ts";
import type { RemoteRefusal } from "../environment/remote-access.ts";
import { environmentQuery } from "../environment/use-environment.ts";
import { layoutQuery } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
import { resolveSpaceSelection, type SpaceSelection } from "./space-selection.ts";
import type { useWindowScene, WindowSceneTarget } from "./window-scene.ts";
import { useWorkbench } from "./workbench-context.ts";
import { workbenchLink, workbenchSearchSchema } from "./workbench-links.ts";
import type { WorkbenchPeekState, WorkbenchStores } from "./workbench-stores.tsx";

// Route-derived state for the workbench frame: refusals, URL Space validation, and the Bot page in the URL.

export const REFUSALS: Record<RemoteRefusal, string> = {
  not_in_account: "This computer is not in your account, or it was unlinked. Check My computers.",
  grant_rejected: "This computer did not accept this connection credential. Please try again.",
  device_revoked:
    "This browser's access was revoked on this computer. If this was a mistake, run sigo devices restore on the computer and reconnect.",
  approval_denied:
    "This computer denied this browser's access request. If that wasn't you, check whether your account was compromised.",
};

/**
 * Resolve the URL-selected Space against the directory and selected core layout (`resolveSpaceSelection`) so sidebar and main area share the same result.
 * Treat references to missing cores or Spaces as unselected and replace invalid search params without adding a history entry.
 */
export function useSelectedSpace(
  requested: SpaceSelection | undefined,
  directory: TerminalDirectory | undefined,
  computerOnline: boolean,
) {
  const { client } = useWorkbench();
  const core = requested && directory?.cores.find((core) => core.coreId === requested.coreId);
  const coreId = core ? core.coreId : "";
  // Shares the same layout query cache as the sidebar Spaces section; avoid concluding while refetching so newly created Spaces are not treated as invalid before cache writeback.
  // Do not poll when the computer or machine target is offline; core/status updates re-enable it on recovery (SIGO-195 review A5).
  const layout = useQuery(
    layoutQuery(
      coreId ? client : undefined,
      coreId,
      computerOnline && layoutReadable("online", core?.machine),
    ),
  );
  const settled = layout.isSuccess && !layout.isFetching;
  const spaceIds = settled ? (layout.data.value?.spaces ?? []).map(({ id }) => id) : undefined;
  return {
    ...resolveSpaceSelection(requested, directory, spaceIds),
    layoutKnown: settled || layout.isError,
  };
}

/** URL Space is invalid (deleted or core gone): replace with a computer-only URL without adding a history entry. */
export function useInvalidSpaceRedirect(
  environmentId: string,
  requested: string | undefined,
  invalid: boolean,
) {
  const router = useRouter();
  useLayoutEffect(() => {
    if (!invalid) return;
    const link = workbenchLink(environmentId);
    const location = router.parseLocation(router.history.location);
    if (location.pathname !== router.buildLocation(link).pathname) return;
    if (workbenchSearchSchema.parse(location.search).space !== requested) return;
    void router.navigate({ ...link, replace: true });
  }, [router, environmentId, requested, invalid]);
}

export function peekSceneKey(
  location: { pathname: string; search: unknown; state: { tabId?: unknown } },
  includeTab = true,
) {
  const { core, space } = workbenchSearchSchema.parse(location.search);
  return JSON.stringify([
    location.pathname,
    core,
    space,
    includeTab ? location.state.tabId : undefined,
  ]);
}

export function useReconcileTerminalPeek(
  chromeStore: WorkbenchStores["chromeStore"],
  peekState: WorkbenchPeekState,
  visible: boolean,
  routedLocation: string,
): void {
  useLayoutEffect(() => {
    if (peekState.target?.kind !== "terminal" || chromeStore.getState().peek !== peekState) return;
    if (!visible) {
      chromeStore.setState({ peek: { target: null, restoreFocus: false } });
    } else if (peekState.location !== routedLocation) {
      // The initial history entry may record its displayed tab after the Peek opens.
      chromeStore.setState({ peek: { ...peekState, location: routedLocation } });
    }
  }, [chromeStore, peekState, visible, routedLocation]);
}

export type CurrentBot = ReturnType<typeof useCurrentBot>;
export const NO_BOT: CurrentBot = { page: false, environmentId: undefined, botId: undefined };

/** Bot conversation opened by the URL (nested Bot route); `page` is false outside Bot pages. */
export function useCurrentBot() {
  const botMatch = useMatch({ from: BOT_ROUTE, shouldThrow: false });
  const parsed = botMatch ? botFromParams(botMatch.params) : undefined;
  return {
    page: botMatch !== undefined,
    environmentId: parsed?.environmentId,
    botId: parsed?.botId,
  };
}

/** Direct-entry targets in a new window (shared links or modified-click tabs) run window handoff once when visible. */
export function useInitialSceneHandoff({
  initial,
  initialLive,
  phase,
  windowScene,
  cache,
}: {
  readonly initial: WindowSceneTarget | undefined;
  readonly initialLive: boolean;
  readonly phase: string;
  readonly windowScene: ReturnType<typeof useWindowScene>;
  readonly cache: QueryClient;
}): void {
  const { client, host } = useWorkbench();
  const entered = useRef(false);
  useLayoutEffect(() => {
    if (!initial || !initialLive || entered.current || phase !== "idle") return;
    // Modified-click tabs may open in the background: wait until the page is visible before moving focus.
    function start() {
      if (!initial || document.hidden || entered.current) return;
      entered.current = true;
      const target = initial;
      void windowScene.open({
        resolve(signal, retry) {
          if (!retry) return target;
          return reconnectEnvironmentProjection(client, { force: true })
            .then(() => cache.fetchQuery(environmentQuery(client, host, "terminals")))
            .then(() => {
              signal.throwIfAborted();
              return target;
            });
        },
        navigate: async () => {},
      });
    }
    start();
    document.addEventListener("visibilitychange", start);
    return () => document.removeEventListener("visibilitychange", start);
  }, [initial, initialLive, phase, windowScene, client, cache, host]);
}
