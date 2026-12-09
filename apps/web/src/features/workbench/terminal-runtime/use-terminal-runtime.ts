// React glue of the WorkbenchTerminalRuntime (ADR-0047 decision 1): each core workspace opens its runtime scope, feeds it the layout
// topology, terminal states, and active scene selection (the runtime decides which sessions are shown and, for relayed Environments,
// which terminals stay mounted), and hands panes of the shown Tab their runtime session to adopt. Sessions themselves never depend on
// React being mounted.
import { terminalStoreKey } from "@sigo/environment/client";
import type { LayoutNode } from "@sigo/layout/contract";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { createContext, use, useLayoutEffect, useRef, useState } from "react";

import type { EnvironmentClient } from "../../environment/environment-api.ts";
import { getEnvironmentProjectionStore } from "../../environment/environment-projection.ts";
import type { CanvasStage, StagePosition } from "../canvas-stage.ts";
import { remoteMountKey, remoteMountPolicy } from "../local-vt/remote-mounts.ts";
import type { WorkbenchStores } from "../workbench-stores.tsx";
import {
  terminalPanes,
  type RuntimeMounts,
  type RuntimeScope,
  type RuntimeSelection,
  type TerminalState,
} from "./workbench-terminal-runtime.ts";
import {
  TerminalRuntimeHost,
  type RuntimeScopeDeps,
  type WorkbenchTerminalSession,
} from "./workbench-terminal-session.ts";

type Scope = RuntimeScope<WorkbenchTerminalSession>;

/** The window's runtime host (created on first use, disposed with the workbench stores). */
export function terminalRuntimeHost(stores: WorkbenchStores): TerminalRuntimeHost {
  const existing = stores.attachments.terminalRuntime;
  if (existing) return existing;
  const created = new TerminalRuntimeHost(stores);
  stores.attachments.terminalRuntime = created;
  return created;
}

/**
 * The core workspace's handle on its runtime scope, provided from the first render so panes know they are runtime-owned before the
 * scope opens (absent outside the layout workbench, e.g. Peek and standalone terminals). `changes` bumps whenever the scope opens,
 * closes, or its slots change.
 */
export class RuntimeScopeHandle {
  scope: Scope | undefined;
  readonly changes = createStore(() => ({ revision: 0 }));
  #stop: (() => void) | undefined;

  attach(scope: Scope | undefined): void {
    this.#stop?.();
    this.#stop = scope?.changes.subscribe(() => this.#bump());
    this.scope = scope;
    this.#bump();
  }

  #bump() {
    this.changes.setState(({ revision }) => ({ revision: revision + 1 }));
  }
}

export const RuntimeScopeContext = createContext<RuntimeScopeHandle | undefined>(undefined);

export interface RuntimeScopeInput {
  readonly stores: WorkbenchStores;
  readonly environmentId: string;
  readonly coreId: string;
  readonly client: EnvironmentClient;
  readonly stage: CanvasStage | undefined;
  readonly spaces: readonly {
    readonly id: string;
    readonly tabs: readonly { readonly id: string; readonly root: LayoutNode }[];
  }[];
  /** Active scene selection of this core's layer. */
  readonly selection: RuntimeSelection;
  /** Recovery generation (core and Machine target recoveries): a change remounts every session under takeover arbitration. */
  readonly recoveries: number;
  readonly deps: Omit<RuntimeScopeDeps, "client" | "stage">;
}

/** Open this core's runtime scope and keep it in sync with layout, terminal states, stage, and recoveries. */
export function useRuntimeScope(input: RuntimeScopeInput): RuntimeScopeHandle {
  const { stores, environmentId, coreId, client, stage, spaces, recoveries, deps, selection } =
    input;
  const relay = client.target.via === "relay";
  const [handle] = useState(() => new RuntimeScopeHandle());
  const [scope, setScope] = useState<Scope>();
  // Latest dependencies for sessions to read lazily (they outlive any single render); refreshed before the scope effects below run.
  const current = useRef<RuntimeScopeDeps | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = stage && { ...deps, client, stage };
  });
  useLayoutEffect(() => {
    const host = terminalRuntimeHost(stores);
    const unprovide = host.provide(environmentId, coreId, () => {
      if (!current.current) throw new Error("Terminal runtime scope opened before its stage");
      return current.current;
    });
    const opened = host.runtime.scope({
      environmentId,
      coreId,
      relay,
      ...(relay && { mounts: relayMounts(environmentId, coreId) }),
    });
    handle.attach(opened);
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect, react/set-state-in-effect -- the scope is an external runtime resource opened with this workspace and handed to render
    setScope(opened);
    return () => {
      if (handle.scope === opened) handle.attach(undefined);
      opened.dispose();
      unprovide();
    };
  }, [stores, environmentId, coreId, relay, handle]);
  // Select before the stage opens sessions, so sessions of the shown Tab open shown.
  const { space: selectedSpace, tab: selectedTab, hidden } = selection;
  useLayoutEffect(() => {
    scope?.select({ space: selectedSpace, tab: selectedTab, hidden });
  }, [scope, selectedSpace, selectedTab, hidden]);
  useLayoutEffect(() => {
    scope?.setLayout(stage);
  }, [scope, stage]);
  const recovered = useRef(recoveries);
  useLayoutEffect(() => {
    if (!scope || recovered.current === recoveries) return;
    recovered.current = recoveries;
    scope.recover();
  }, [scope, recoveries]);
  useTopology(scope, client, coreId, spaces);
  return handle;
}

/** The shared remote mount policy of a relayed Environment, keyed per core (cores of one Environment may share addresses). */
function relayMounts(environmentId: string, coreId: string): RuntimeMounts {
  return {
    setSpace: (addresses) =>
      remoteMountPolicy(environmentId).setSpace(
        new Set([...addresses].map((address) => remoteMountKey(coreId, address))),
        coreId,
      ),
  };
}

/** Feed layout topology and live terminal states to the scope; re-sync whenever a placed terminal's state changes. */
function useTopology(
  scope: Scope | undefined,
  client: EnvironmentClient,
  coreId: string,
  spaces: RuntimeScopeInput["spaces"],
) {
  useLayoutEffect(() => {
    if (!scope) return;
    const store = getEnvironmentProjectionStore(client);
    const state = (address: string): TerminalState => {
      const terminal = store.terminals.get(terminalStoreKey(coreId, address));
      return terminal?.state === "live" || terminal?.state === "finished"
        ? terminal.state
        : undefined;
    };
    scope.setTopology(spaces, state);
    const sync = () => scope.setTopology(spaces, state);
    const stops = [store.retain()];
    for (const space of spaces)
      for (const tab of space.tabs)
        for (const { address } of terminalPanes(tab.root))
          stops.push(store.terminals.subscribe(terminalStoreKey(coreId, address), sync));
    return () => {
      for (const stop of stops) stop();
    };
  }, [scope, client, coreId, spaces]);
}

/** The runtime session of a pane in the shown Tab (undefined until it opens, e.g. before the stage or terminal state arrives). */
export function useRuntimeSlot(
  position: StagePosition | undefined,
): WorkbenchTerminalSession | undefined {
  const handle = use(RuntimeScopeContext);
  // Read inside the selector: the slot lives in the runtime, and the store only signals that it may have changed.
  return useStore(handle?.changes ?? NO_CHANGES, () =>
    position ? handle?.scope?.slot(position)?.session : undefined,
  );
}

const NO_CHANGES = createStore(() => ({ revision: 0 }));

/** Whether panes render inside a runtime scope (layout workbench) rather than owning their own session (Peek, standalone). */
export function useRuntimeOwned(): boolean {
  return use(RuntimeScopeContext) !== undefined;
}
