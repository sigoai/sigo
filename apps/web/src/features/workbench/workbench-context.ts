import { createContext, use } from "react";

import type { RouterContext } from "../../router.tsx";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { hostRelayAccount, readDesktopService } from "../desktop/host-relay-account.ts";
import {
  computerClient,
  environmentClient,
  type EnvironmentClient,
  type EnvironmentTarget,
} from "../environment/environment-api.ts";
import { browserRelayAccount, type RelayAccount } from "../environment/remote-connection.ts";
import { useWebAccessState } from "../security/access-scopes.ts";

// Which computer the workbench opens: resolved from the `/computers/$environmentId` route param, router context
// (local environment connection and Host dimensions), and the root-validated `service`, then passed via React context to workbench components and hooks. Never reads the URL bar at module load time.

export interface Workbench {
  /** Has a native shell (Host): desktop. */
  readonly host: boolean;
  /** The computer shown in the main area. */
  readonly environmentId: string;
  /** Whether the main area is local (opening this computer's Host daemon directly via local environment connection); always false on hosted Web. */
  readonly local: boolean;
  /** Local environment ID under a local environment connection; undefined when none exists (hosted Web). */
  readonly localEnvironmentId: string | undefined;
  /** Service used to open other computers via Relay: the browser's selected Service, or desktop's configured account Service (undefined when unconfigured). */
  readonly service: URL | undefined;
  /** Source of account credentials when opening other computers via Relay: browser requests the account Service directly; desktop proxies through the main process (SIGO-167). */
  readonly relayAccount: RelayAccount | undefined;
  /** Environment client for the main area's computer. */
  readonly client: EnvironmentClient;
}

/**
 * Cache resolved workbenches by inputs (SIGO-296): this is the context value for the entire workbench tree,
 * so returning a fresh object on every URL change (new search or URL instance) would rerender all panes and sidebar rows on click.
 * Returns the same object for the same Host, local environment, Service, and computer.
 */
const NO_HOST = {};
const resolved = new WeakMap<object, Map<string, Workbench | undefined>>();

/**
 * Resolve the workbench along two dimensions: the local computer uses only the local environment connection so desktop
 * and local browser both hit same-origin `/api`; all other computers go through the Service's Relay using the shared Web Relay client (ADR-0014).
 * Host only determines the Relay Service and credential source. Returns undefined when opening another computer without an available Service (page prompts to enter from a Service link).
 */
export function resolveWorkbench(route: {
  host: DesktopWorkbench | undefined;
  localEnvironmentId: string | undefined;
  service: URL | undefined;
  environmentId: string;
}): Workbench | undefined {
  const { environmentId, host, localEnvironmentId } = route;
  const service = host ? readDesktopService(host) : route.service;
  let byHost = resolved.get(host ?? NO_HOST);
  if (!byHost) {
    byHost = new Map();
    resolved.set(host ?? NO_HOST, byHost);
  }
  const key = JSON.stringify([localEnvironmentId, service?.href, environmentId]);
  if (byHost.has(key)) return byHost.get(key);
  const workbench = buildWorkbench(host, localEnvironmentId, service, environmentId);
  byHost.set(key, workbench);
  return workbench;
}

function buildWorkbench(
  host: DesktopWorkbench | undefined,
  localEnvironmentId: string | undefined,
  service: URL | undefined,
  environmentId: string,
): Workbench | undefined {
  const local = localEnvironmentId !== undefined && environmentId === localEnvironmentId;
  const relayAccount = !service
    ? undefined
    : host
      ? hostRelayAccount(host)
      : browserRelayAccount(service);
  let target: EnvironmentTarget;
  if (local) target = { via: "local", environmentId };
  else if (service && relayAccount)
    target = { via: "relay", service, environmentId, account: relayAccount };
  else return undefined;
  return {
    host: Boolean(host),
    environmentId,
    local,
    localEnvironmentId,
    service,
    relayAccount,
    client: environmentClient(target),
  };
}

/**
 * Resolve a computer's workbench in a route. Returns undefined when desktop lacks a local environment ID
 * (wiring error already redirected by the guard) or when opening another computer without a Service.
 */
export function workbenchForRoute(
  context: RouterContext,
  service: URL | undefined,
  environmentId: string,
): Workbench | undefined {
  const localEnvironmentId = context.local?.environmentId;
  if (context.host && !localEnvironmentId) return undefined;
  return resolveWorkbench({ host: context.host, localEnvironmentId, service, environmentId });
}

export const WorkbenchContext = createContext<Workbench | undefined>(undefined);

/** Current workbench; only valid inside `/computers/$environmentId`. */
export function useWorkbench(): Workbench {
  const workbench = use(WorkbenchContext);
  if (!workbench) throw new Error("useWorkbench must be used inside the computer workbench route.");
  return workbench;
}

const perComputer = new WeakMap<Workbench, Map<string, Workbench>>();

/**
 * Workbench for a mounted computer layer in the main area (same identity, swapped to that computer's client).
 * Cached by (workbench, computer) (SIGO-296): each layer's context value is computed inside a list loop where
 * React Compiler cannot memoize objects, so a fresh object per render would rerender every pane in that layer.
 */
export function computerWorkbench(workbench: Workbench, environmentId: string): Workbench {
  let byId = perComputer.get(workbench);
  if (!byId) {
    byId = new Map();
    perComputer.set(workbench, byId);
  }
  let layer = byId.get(environmentId);
  const client = computerClient(workbench, environmentId);
  if (!layer || layer.client !== client) {
    layer = { ...workbench, environmentId, local: client.target.via === "local", client };
    byId.set(environmentId, layer);
  }
  return layer;
}

/** Environment client for a given computer (used by sidebar aggregation and terminal host lookups). */
export function useComputerClient(environmentId: string): EnvironmentClient {
  const workbench = useWorkbench();
  const read = () => computerClient(workbench, environmentId);
  return useWebAccessState(read);
}
