import { createContext, use } from "react";

import type { RouterContext } from "../../router.tsx";
import type { DesktopWorkbench } from "../host/host-bridge.ts";
import { hostRelayAccount, readDesktopService } from "../host/host-relay-account.ts";
import { useWebAccessState } from "../security/access-scopes.ts";
import {
  computerClient,
  environmentClient,
  type EnvironmentClient,
  type EnvironmentTarget,
} from "./environment-api.ts";
import { browserRelayAccount, type RelayAccount } from "./remote-connection.ts";

// Active Environment / Computer session context shared by retained non-terminal features (Bots, Routines,
// Connectors, Skills, Model access, Devices, Explainers, Settings, Cloud) and the pre-cutover Workbench.
// Resolved from route params, router context, and the root-validated Service; never reads the URL bar at module load time.

export interface EnvironmentSession {
  /** Has a native shell (Host): desktop. */
  readonly host: boolean;
  /** The computer currently opened in this view. */
  readonly environmentId: string;
  /** Whether the current computer is local (opening this computer's Host daemon directly via local environment connection); always false on hosted Web. */
  readonly local: boolean;
  /** Local environment ID under a local environment connection; undefined when none exists (hosted Web). */
  readonly localEnvironmentId: string | undefined;
  /** Service used to open other computers via Relay: the browser's selected Service, or desktop's configured account Service (undefined when unconfigured). */
  readonly service: URL | undefined;
  /** Source of account credentials when opening other computers via Relay: browser requests the account Service directly; desktop proxies through the main process (SIGO-167). */
  readonly relayAccount: RelayAccount | undefined;
  /** Environment client for the current computer. */
  readonly client: EnvironmentClient;
}

/**
 * Cache resolved sessions by inputs (SIGO-296): this is the context value for the entire computer tree,
 * so returning a fresh object on every URL change would rerender all consumers on click.
 */
const NO_HOST = {};
const resolved = new WeakMap<object, Map<string, EnvironmentSession | undefined>>();

export function resolveEnvironmentSession(route: {
  host: DesktopWorkbench | undefined;
  localEnvironmentId: string | undefined;
  service: URL | undefined;
  environmentId: string;
}): EnvironmentSession | undefined {
  const { environmentId, host, localEnvironmentId } = route;
  const service = host ? readDesktopService(host) : route.service;
  let byHost = resolved.get(host ?? NO_HOST);
  if (!byHost) {
    byHost = new Map();
    resolved.set(host ?? NO_HOST, byHost);
  }
  const key = JSON.stringify([localEnvironmentId, service?.href, environmentId]);
  if (byHost.has(key)) return byHost.get(key);
  const session = buildEnvironmentSession(host, localEnvironmentId, service, environmentId);
  byHost.set(key, session);
  return session;
}

function buildEnvironmentSession(
  host: DesktopWorkbench | undefined,
  localEnvironmentId: string | undefined,
  service: URL | undefined,
  environmentId: string,
): EnvironmentSession | undefined {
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

/** Resolve a computer's EnvironmentSession in a route. */
export function environmentSessionForRoute(
  context: RouterContext,
  service: URL | undefined,
  environmentId: string,
): EnvironmentSession | undefined {
  const localEnvironmentId = context.local?.environmentId;
  if (context.host && !localEnvironmentId) return undefined;
  return resolveEnvironmentSession({
    host: context.host,
    localEnvironmentId,
    service,
    environmentId,
  });
}

export const EnvironmentContext = createContext<EnvironmentSession | undefined>(undefined);

/** Current computer's EnvironmentSession; valid inside `/computers/$environmentId` (or any EnvironmentContext provider). */
export function useEnvironmentContext(): EnvironmentSession {
  const session = use(EnvironmentContext);
  if (!session)
    throw new Error("useEnvironmentContext must be used inside an EnvironmentContext provider.");
  return session;
}

const perComputer = new WeakMap<EnvironmentSession, Map<string, EnvironmentSession>>();

/**
 * EnvironmentSession for a mounted computer layer (same identity, swapped to that computer's client).
 * Cached by (session, computer) (SIGO-296).
 */
export function computerEnvironmentSession(
  session: EnvironmentSession,
  environmentId: string,
): EnvironmentSession {
  let byId = perComputer.get(session);
  if (!byId) {
    byId = new Map();
    perComputer.set(session, byId);
  }
  let layer = byId.get(environmentId);
  const client = computerClient(session, environmentId);
  if (!layer || layer.client !== client) {
    layer = { ...session, environmentId, local: client.target.via === "local", client };
    byId.set(environmentId, layer);
  }
  return layer;
}

/** Environment client for a given computer. */
export function useComputerClient(environmentId: string): EnvironmentClient {
  const session = useEnvironmentContext();
  const read = () => computerClient(session, environmentId);
  return useWebAccessState(read);
}
