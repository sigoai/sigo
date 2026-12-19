import {
  paneName,
  terminalPaneNodes,
  type LayoutSnapshot,
  type LayoutNode,
} from "@sigo/layout/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { hashKey, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { use, type MouseEvent } from "react";

import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { computerClient } from "../environment/environment-api.ts";
import { reconnectEnvironmentProjection } from "../environment/environment-projection.ts";
import { environmentQuery } from "../environment/use-environment.ts";
import { computerSpaces } from "../workbench/computer-spaces.ts";
import { layoutQuery, type LayoutView } from "../workbench/layout-api.ts";
import { findPane } from "../workbench/layout-tree.tsx";
import type { NamedPanePreference } from "../workbench/palette-pane-names.ts";
import { useTerminalPeek } from "../workbench/peek/terminal-peek-context.ts";
import { defaultSpaceSelection } from "../workbench/space-selection.ts";
import { keepDisplayedScene, opensHere, useSceneNavigation } from "../workbench/use-open-scene.ts";
import {
  focusWhenReady,
  WindowSceneContext,
  WindowSceneResolutionError,
  type WindowSceneTarget,
} from "../workbench/window-scene.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { searchId, workbenchSearchSchema } from "../workbench/workbench-links.ts";
import { workbenchPosition, type PanePosition } from "../workbench/workbench-position.ts";
import { useOptionalWorkbenchStores } from "../workbench/workbench-stores.tsx";

function matchesTerminal(node: LayoutNode | undefined, address: string, name?: string) {
  return (
    node?.type === "block" &&
    node.content?.terminal === address &&
    (name === undefined || paneName(node) === name)
  );
}

function firstTerminalPane(node: LayoutNode, address: string, name?: string): string | undefined {
  for (const pane of terminalPaneNodes(node)) {
    if (matchesTerminal(pane, address, name)) return pane.id;
  }
  return undefined;
}

export function locateTerminal(
  document: LayoutSnapshot | null,
  address: string,
  current: { spaceId: string; tabId?: string | undefined; paneId?: string | undefined } | undefined,
  namedPane?: NamedPanePreference,
) {
  let firstMatch: PanePosition | undefined;
  let spaceMatch: typeof firstMatch;
  for (const space of document?.spaces ?? []) {
    if (namedPane?.spaceId !== undefined && namedPane.spaceId !== space.id) continue;
    for (const tab of space.tabs) {
      const inCurrentSpace = current?.spaceId === space.id;
      const inCurrentTab = inCurrentSpace && current?.tabId === tab.id;
      const focused = inCurrentTab && current?.paneId;
      const paneId =
        focused && matchesTerminal(findPane(tab.root, focused), address, namedPane?.name)
          ? focused
          : firstTerminalPane(tab.root, address, namedPane?.name);
      if (!paneId) continue;
      const match = { spaceId: space.id, tabId: tab.id, paneId };
      if (inCurrentTab) return match;
      if (inCurrentSpace) spaceMatch ??= match;
      firstMatch ??= match;
    }
  }
  return spaceMatch ?? firstMatch;
}

/** When no snapshot exists yet, use whichever layout arrives first from fetch or push; cancelling this intent does not affect other layout subscriptions. */
function firstLayout(
  cache: QueryClient,
  query: ReturnType<typeof layoutQuery>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const key = hashKey(query.queryKey);
  return new Promise<void>((resolve, reject) => {
    const stop = () => fail(signal.reason);
    const unsubscribe = cache.getQueryCache().subscribe(({ query: updated }) => {
      if (updated.queryHash === key && cache.getQueryData(query.queryKey)) ready();
    });
    function cleanup() {
      unsubscribe();
      signal.removeEventListener("abort", stop);
    }
    function ready() {
      cleanup();
      resolve();
    }
    function fail(reason: unknown) {
      cleanup();
      reject(reason);
    }
    signal.addEventListener("abort", stop, { once: true });
    void cache.fetchQuery(query).then(ready, fail);
  });
}

/** Browser links keep their native new-tab behavior; Electron opens internal links in its workbench. */
export function useInboxNavigation() {
  const desktop = useDesktopBridge();
  const open = useOpenWorkbenchTerminal();
  return (event: MouseEvent, reference: TerminalReference, onOpen?: () => void) => {
    const internalDesktopClick = desktop && (event.button === 0 || event.button === 1);
    if (event.defaultPrevented || (!internalDesktopClick && !opensHere(event))) return false;
    event.preventDefault();
    return open(reference, onOpen);
  };
}

interface TerminalOpenOptions {
  /** Consume this route entry with REPLACE once the destination is available. */
  legacy?: boolean;
  /** Choose the Pane whose name matched in the palette, if it still exists. */
  namedPane?: NamedPanePreference | undefined;
}

/** Resolve the authorized target layout before choosing between pane focus and an observing Peek. */
export function useOpenWorkbenchTerminal() {
  const desktopHost = useDesktopHost();
  const stores = useOptionalWorkbenchStores();
  const peek = useTerminalPeek();
  const navigate = useSceneNavigation();
  const router = useRouter();
  const workbench = useWorkbench();
  const cache = useQueryClient();
  const scene = use(WindowSceneContext);

  if (desktopHost && (!stores || !scene)) {
    return (reference: TerminalReference, onOpen?: () => void): Promise<boolean> => {
      desktopHost.openTerminalPane({
        environmentId: reference.environmentId,
        terminalId: reference.terminalId,
        coreId: reference.coreId,
        peek: false,
      });
      onOpen?.();
      return Promise.resolve(true);
    };
  }
  if (!stores) throw new Error("Workbench stores are not mounted.");
  if (!scene) throw new Error("Workbench window is missing scene handoff.");

  return (
    reference: TerminalReference,
    onOpen?: () => void,
    { legacy = false, namedPane }: TerminalOpenOptions = {},
  ): Promise<boolean> => {
    const { environmentId, coreId, terminalId: address } = reference;
    const visible = workbenchPosition(stores);
    const startAddress = router.history.location;
    const location = router.parseLocation(startAddress);
    const [, params, leaf] = router.getMatchedRoutes(location.pathname);
    const here = params.environmentId === environmentId;
    const inWorkbench = here && leaf?.id === "/computers/$environmentId";
    const current =
      here && visible?.environmentId === environmentId && visible.coreId === coreId
        ? visible
        : undefined;
    const search = workbenchSearchSchema.parse(location.search);
    const linkedPosition =
      here && legacy && search.core === coreId && search.space
        ? { spaceId: search.space, tabId: searchId.parse(startAddress.state.tabId) }
        : undefined;
    const preferred = linkedPosition ?? current;
    const client = computerClient(workbench, environmentId);
    const directory = environmentQuery(client, workbench.host, "terminals");
    const freshDirectory = environmentQuery(client, workbench.host, "terminals", true);
    const query = layoutQuery(client, coreId);
    let opensPeek = false;
    let latest: { document: LayoutSnapshot | null; target: WindowSceneTarget } | undefined;

    function latestTarget(): WindowSceneTarget {
      const snapshot = cache.getQueryData(query.queryKey);
      if (!snapshot) throw new Error("Could not read the layout for this terminal.");
      if (latest?.document === snapshot.value) return latest.target;
      const target = resolveLayout(snapshot);
      latest = { document: snapshot.value, target };
      return target;
    }

    function resolveLayout(snapshot: LayoutView): WindowSceneTarget {
      const pane =
        (namedPane && locateTerminal(snapshot.value, address, preferred, namedPane)) ??
        locateTerminal(snapshot.value, address, preferred);
      opensPeek = !pane;
      if (pane) return { kind: "workbench", environmentId, coreId, ...pane };

      const space = preferred && snapshot.value?.spaces.find(({ id }) => id === preferred.spaceId);
      if (space) {
        const tabId =
          preferred.tabId && space.tabs.some(({ id }) => id === preferred.tabId)
            ? preferred.tabId
            : undefined;
        return {
          kind: "workbench",
          environmentId,
          coreId,
          spaceId: space.id,
          ...(tabId && { tabId }),
        };
      }
      const core = cache.getQueryData(directory.queryKey);
      const owner =
        core?.kind === "directory" && core.directory.cores.find((item) => item.coreId === coreId);
      const fallback = owner && defaultSpaceSelection(computerSpaces([owner], [snapshot]), coreId);
      return fallback
        ? { kind: "workbench", environmentId, ...fallback }
        : { kind: "empty", environmentId, coreId };
    }

    const readDirectory = () => cache.getQueryData(directory.queryKey);

    function targetCore(access: NonNullable<ReturnType<typeof readDirectory>>) {
      if (access.kind !== "directory")
        throw new WindowSceneResolutionError(
          "Could not access the target computer. Please try again.",
        );
      return access.directory.cores.find((core) => core.coreId === coreId);
    }

    async function resolve(signal: AbortSignal, retry: boolean) {
      if (retry) await reconnectEnvironmentProjection(client, { force: true });
      const access =
        retry || !here
          ? await cache.fetchQuery(freshDirectory)
          : await cache.ensureQueryData(directory);
      signal.throwIfAborted();
      const owner = targetCore(access);
      if (!owner?.terminals.some((terminal) => terminal.terminalId === address)) {
        const refreshed = await cache.fetchQuery(freshDirectory);
        signal.throwIfAborted();
        const refreshedCore = targetCore(refreshed);
        if (!refreshedCore)
          throw new WindowSceneResolutionError(
            "Terminal link is no longer valid: its core is unavailable.",
          );
        if (!refreshedCore.terminals.some((terminal) => terminal.terminalId === address))
          throw new WindowSceneResolutionError(
            "Terminal link is no longer valid: this terminal is unavailable.",
          );
      }
      if (!cache.getQueryData(query.queryKey)) await firstLayout(cache, query, signal);
      signal.throwIfAborted();
      return latestTarget();
    }

    // A same-workbench action can use its already-authorized directory and layout synchronously.
    const access = readDirectory();
    const validated =
      !legacy &&
      inWorkbench &&
      access?.kind === "directory" &&
      access.directory.cores.some(
        (core) =>
          core.coreId === coreId &&
          core.terminals.some((terminal) => terminal.terminalId === address),
      );
    const target = validated && cache.getQueryData(query.queryKey) ? latestTarget() : undefined;
    if (target && !opensPeek && keepDisplayedScene(stores, scene, target)) {
      peek?.close();
      if (target.kind === "workbench" && target.paneId) {
        const selector = `.window-scene-slot[data-scene-role="active"] .workbench-tree:not([hidden]) [data-layout-pane="${CSS.escape(target.paneId)}"]`;
        focusWhenReady(() => document.querySelector(selector), undefined);
      }
      onOpen?.();
      return Promise.resolve(true);
    }

    return scene.open({
      choice: { kind: "terminal", reference },
      resolve: (signal, retry) => (!retry && target ? target : resolve(signal, retry)),
      revalidate: latestTarget,
      openInPlace(target) {
        if (opensPeek && inWorkbench && !legacy && peek?.open(reference)) {
          onOpen?.();
          return true;
        }
        // A pending cross-workbench handoff leaves its source Peek visible until the scene changes.
        if (
          !opensPeek &&
          current &&
          target.kind === "workbench" &&
          target.spaceId === current.spaceId &&
          target.tabId === current.tabId
        )
          peek?.close();
        return false;
      },
      async navigate(target, isLatest) {
        const entry = router.history.location;
        if (
          legacy &&
          (entry.pathname !== startAddress.pathname ||
            entry.state.__TSR_index !== startAddress.state.__TSR_index)
        )
          return;
        await navigate(target, legacy, true);
        if (!isLatest()) return;
        if (opensPeek && !peek?.open(reference)) return;
        onOpen?.();
      },
    });
  };
}
