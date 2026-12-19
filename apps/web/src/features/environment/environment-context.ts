import { createContext, use } from "react";

import type { RouterContext } from "../../router.tsx";
import { useWebAccessState } from "../security/access-scopes.ts";
import {
  computerClient,
  environmentClient,
  type EnvironmentClient,
  type EnvironmentTarget,
} from "./environment-api.ts";
import { browserRelayAccount, type RelayAccount } from "./remote-connection.ts";

// Active Environment / Computer session context shared by retained non-terminal features (Bots, Routines,
// Connectors, Skills, Model access, Devices, Explainers, Settings, Cloud).
// Resolved from route params, router context, and the root-validated Service; never reads the URL bar at module load time.

export interface EnvironmentSession {
  /** Has a native shell (Host): desktop Web surface. */
  readonly host: boolean;
  /** The computer currently opened in this view. */
  readonly environmentId: string;
  /** Whether the current computer is connected via the Desktop local carrier; always false in browser Web. */
  readonly local: boolean;
  /** Local environment ID when hosted inside Desktop; undefined in browser Web. */
  readonly localEnvironmentId: string | undefined;
  /** Service used to open computers via Relay. */
  readonly service: URL | undefined;
  /** Source of account credentials when opening computers via Relay. */
  readonly relayAccount: RelayAccount | undefined;
  /** Environment client for the current computer. */
  readonly client: EnvironmentClient;
}

/**
 * Cache resolved sessions by inputs (SIGO-296): this is the context value for the computer tree,
 * so returning a fresh object on every URL change would rerender all consumers on click.
 */
const resolved = new Map<string, EnvironmentSession | undefined>();

export function resolveEnvironmentSession(route: {
  service: URL | undefined;
  environmentId: string;
}): EnvironmentSession | undefined {
  const { environmentId, service } = route;
  const key = JSON.stringify([service?.href, environmentId]);
  const existing = resolved.get(key);
  if (existing !== undefined) {
    // Re-resolve when the underlying EnvironmentClient was replaced after sign-out or reconnect.
    const currentClient = environmentClient(existing.client.target);
    if (currentClient === existing.client) return existing;
    const refreshed: EnvironmentSession = { ...existing, client: currentClient };
    resolved.set(key, refreshed);
    return refreshed;
  }
  const session = buildEnvironmentSession(service, environmentId);
  resolved.set(key, session);
  return session;
}

function buildEnvironmentSession(
  service: URL | undefined,
  environmentId: string,
): EnvironmentSession | undefined {
  if (!service) return undefined;
  const relayAccount = browserRelayAccount(service);
  const target: EnvironmentTarget = {
    via: "relay",
    service,
    environmentId,
    account: relayAccount,
  };
  return {
    host: false,
    environmentId,
    local: false,
    localEnvironmentId: undefined,
    service,
    relayAccount,
    client: environmentClient(target),
  };
}

/** Resolve a computer's EnvironmentSession in a route. */
export function environmentSessionForRoute(
  _context: RouterContext,
  service: URL | undefined,
  environmentId: string,
): EnvironmentSession | undefined {
  return resolveEnvironmentSession({ service, environmentId });
}

export const EnvironmentContext = createContext<EnvironmentSession | undefined>(undefined);

/** Current computer's EnvironmentSession, or undefined when rendered outside an EnvironmentContext provider (e.g. account home `/`). */
export function useOptionalEnvironmentContext(): EnvironmentSession | undefined {
  return use(EnvironmentContext);
}

/** Current computer's EnvironmentSession; valid inside an EnvironmentContext provider. */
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
