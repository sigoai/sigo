import { readRelayOrigin } from "@sigo/relay/contract";
import { createKeyedStore } from "@sigo/state";
import {
  useKeyedStore,
  type AccessScopeCleanup,
  type AccessScopeCoordinator,
  type RemoteAccessScope,
} from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, type Dispatch, type SetStateAction } from "react";

import type { TerminalLink } from "./terminal-link.ts";

// In-memory per-terminal draft store (SIGO-613): holds unsent composer text separately for
// Terminal view and Chat view across screen unmounts and terminal switches. Drafts stay strictly
// in process memory (never persisted to SQLite or SecureStore) and are cleared synchronously on
// confirmed send, Environment revocation, or Service sign-out.

export type TerminalDraftView = "terminal" | "chat";

export interface TerminalDraftTarget {
  /** Service origin owning the Environment (normalized via `readRelayOrigin`). */
  readonly serviceOrigin: string;
  /** Cloud/account Environment ID matching `RemoteAccessScope.environmentId`. */
  readonly environmentId: string;
  /** Terminal reference inside that Environment. */
  readonly reference: TerminalReference;
}

export interface UseTerminalDraftOptions {
  readonly enabled?: boolean | undefined;
  readonly accessSignal?: AbortSignal | undefined;
}

export type TerminalDraftAccessPort = Pick<AccessScopeCoordinator, "isClosed" | "listen">;

export interface TerminalDraftStore {
  get(target: TerminalDraftTarget, view: TerminalDraftView): string;
  set(target: TerminalDraftTarget, view: TerminalDraftView, next: SetStateAction<string>): void;
  clear(target: TerminalDraftTarget, view: TerminalDraftView): void;
  clearTerminal(target: TerminalDraftTarget): void;
  clearScope(scope: AccessScopeCleanup): void;
  clearAll(): void;
  bindAccess(access: TerminalDraftAccessPort): () => void;
  useDraft(
    target: TerminalDraftTarget,
    view: TerminalDraftView,
    options?: UseTerminalDraftOptions,
  ): readonly [string, Dispatch<SetStateAction<string>>];
}

function normalizeOrigin(origin: string): string {
  return readRelayOrigin(origin)?.origin ?? origin;
}

function draftKeyFromParts(
  origin: string,
  environmentId: string,
  refEnvironmentId: string,
  coreId: string,
  address: string,
  view: TerminalDraftView,
): string {
  return JSON.stringify([origin, environmentId, refEnvironmentId, coreId, address, view]);
}

function draftKey(target: TerminalDraftTarget, view: TerminalDraftView): string {
  return draftKeyFromParts(
    normalizeOrigin(target.serviceOrigin),
    target.environmentId,
    target.reference.environmentId,
    target.reference.coreId,
    target.reference.address,
    view,
  );
}

const identity = (value: string): string => value;

export function terminalDraftTargetFromLink(link: TerminalLink): TerminalDraftTarget {
  return {
    serviceOrigin: link.service.origin,
    environmentId: link.environmentId,
    reference: link.reference,
  };
}

export function createTerminalDraftStore(): TerminalDraftStore {
  const store = createKeyedStore<string, string>({ equals: Object.is });
  const scopes = new Map<string, RemoteAccessScope>();
  let boundAccess: TerminalDraftAccessPort | undefined;
  let unlisten: (() => void) | undefined;

  function clearKey(key: string): void {
    scopes.delete(key);
    store.delete(key);
  }

  function writeKey(
    key: string,
    scope: RemoteAccessScope,
    next: SetStateAction<string>,
    accessSignal?: AbortSignal,
  ): void {
    const current = store.get(key) ?? "";
    const value = typeof next === "function" ? next(current) : next;
    if (value === "") {
      clearKey(key);
      return;
    }
    if (accessSignal?.aborted || boundAccess?.isClosed(scope)) return;
    scopes.set(key, scope);
    store.set(key, value);
  }

  function clearScope(scope: AccessScopeCleanup): void {
    const origin = normalizeOrigin(scope.origin);
    store.batch(() => {
      for (const [key, entry] of scopes) {
        if (entry.origin !== origin) continue;
        if (scope.kind === "environment" && entry.environmentId !== scope.environmentId) continue;
        scopes.delete(key);
        store.delete(key);
      }
    });
  }

  function clearTerminal(target: TerminalDraftTarget): void {
    store.batch(() => {
      clearKey(draftKey(target, "terminal"));
      clearKey(draftKey(target, "chat"));
    });
  }

  function clearAll(): void {
    scopes.clear();
    store.clear();
  }

  function bindAccess(access: TerminalDraftAccessPort): () => void {
    unlisten?.();
    boundAccess = access;
    const stop = access.listen((scope, environments, staleOnly) => {
      if (!staleOnly) {
        clearScope(scope);
        return;
      }
      for (const environment of environments) {
        clearScope({ kind: "environment", ...environment });
      }
    });
    unlisten = stop;
    return () => {
      stop();
      if (boundAccess === access) {
        boundAccess = undefined;
        unlisten = undefined;
      }
    };
  }

  function useDraft(
    target: TerminalDraftTarget,
    view: TerminalDraftView,
    options?: UseTerminalDraftOptions,
  ): readonly [string, Dispatch<SetStateAction<string>>] {
    const enabled = options?.enabled ?? true;
    const accessSignal = options?.accessSignal;
    const origin = normalizeOrigin(target.serviceOrigin);
    const { environmentId } = target;
    const { environmentId: refEnvironmentId, coreId, address } = target.reference;
    const key = draftKeyFromParts(origin, environmentId, refEnvironmentId, coreId, address, view);
    const draft = useKeyedStore(store, key, identity, enabled) ?? "";

    useEffect(() => {
      if (!enabled || !accessSignal) return;
      const forget = () => clearKey(key);
      if (accessSignal.aborted) {
        forget();
        return;
      }
      accessSignal.addEventListener("abort", forget, { once: true });
      return () => accessSignal.removeEventListener("abort", forget);
    }, [enabled, accessSignal, key]);

    const setDraft: Dispatch<SetStateAction<string>> = (next) => {
      writeKey(key, { origin, environmentId }, next, accessSignal);
    };

    return [draft, setDraft];
  }

  return {
    get: (target, view) => store.get(draftKey(target, view)) ?? "",
    set: (target, view, next) => {
      const origin = normalizeOrigin(target.serviceOrigin);
      writeKey(
        draftKeyFromParts(
          origin,
          target.environmentId,
          target.reference.environmentId,
          target.reference.coreId,
          target.reference.address,
          view,
        ),
        { origin, environmentId: target.environmentId },
        next,
      );
    },
    clear: (target, view) => clearKey(draftKey(target, view)),
    clearTerminal,
    clearScope,
    clearAll,
    bindAccess,
    useDraft,
  };
}

export const terminalDrafts = createTerminalDraftStore();

export function useTerminalDraft(
  target: TerminalDraftTarget,
  view: TerminalDraftView,
  options?: UseTerminalDraftOptions,
): readonly [string, Dispatch<SetStateAction<string>>] {
  return terminalDrafts.useDraft(target, view, options);
}
