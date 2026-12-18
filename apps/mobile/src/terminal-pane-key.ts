import { readRelayOrigin } from "@sigo/relay/contract";
import {
  remoteAccessStorageKey,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "@sigo/state/react";

import type { TerminalDraftTarget } from "./terminal-drafts.ts";

// One name for a terminal pane across its draft, send history, and way of typing (SIGO-716/717): the Service origin is
// normalized once here, so a scope written in another form (trailing slash, upper case, surrounding spaces) still
// names the same pane.

/** One pane inside a Service and Environment scope. */
export interface TerminalInputPane {
  readonly scope: RemoteAccessScope;
  readonly coreId: string;
  readonly address: string;
}

/** Canonical Service origin (`readRelayOrigin`); a value that is not a Service origin is kept trimmed. */
export function normalizeServiceOrigin(origin: string): string {
  const trimmed = origin.trim();
  if (trimmed === "") return "";
  return readRelayOrigin(trimmed)?.origin ?? trimmed;
}

export function normalizeScope(scope: RemoteAccessScope): RemoteAccessScope {
  return { origin: normalizeServiceOrigin(scope.origin), environmentId: scope.environmentId };
}

export function normalizeScopeCleanup(scope: AccessScopeCleanup): AccessScopeCleanup {
  return { ...scope, origin: normalizeServiceOrigin(scope.origin) };
}

/** Stable key of a pane: the scope's storage key, then the core and address, each URI-encoded. */
export function inputPaneKey(pane: TerminalInputPane): string {
  const scope = remoteAccessStorageKey(normalizeScope(pane.scope));
  return `${scope}:${encodeURIComponent(pane.coreId)}:${encodeURIComponent(pane.address)}`;
}

export function terminalInputPane(target: TerminalDraftTarget): TerminalInputPane {
  return {
    scope: {
      origin: normalizeServiceOrigin(target.serviceOrigin),
      environmentId: target.environmentId,
    },
    coreId: target.reference.coreId,
    address: target.reference.terminalId,
  };
}

/** Inverse of `terminalInputPane`: the pane's terminal lives in the scope's Environment. */
export function terminalInputTarget(pane: TerminalInputPane): TerminalDraftTarget {
  const { origin, environmentId } = normalizeScope(pane.scope);
  return {
    serviceOrigin: origin,
    environmentId,
    reference: { environmentId, coreId: pane.coreId, terminalId: pane.address },
  };
}
