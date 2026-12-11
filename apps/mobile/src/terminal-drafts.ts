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

// In-memory per-terminal and per-Bot draft stores (SIGO-612/613): hold unsent composer text
// across screen unmounts, detail switches, and narrow <-> iPad split resizes. Drafts stay
// strictly in process memory (never persisted to SQLite or SecureStore) and are cleared
// synchronously on confirmed send, Environment revocation, or Service sign-out.

export type TerminalDraftView = "terminal" | "chat";

export interface TerminalDraftTarget {
  /** Service origin owning the Environment (normalized via `readRelayOrigin`). */
  readonly serviceOrigin: string;
  /** Cloud/account Environment ID matching `RemoteAccessScope.environmentId`. */
  readonly environmentId: string;
  /** Terminal reference inside that Environment. */
  readonly reference: TerminalReference;
}

export interface BotDraftTarget {
  /** Service origin owning the Environment (normalized via `readRelayOrigin`). */
  readonly serviceOrigin: string;
  /** Cloud/account Environment ID matching `RemoteAccessScope.environmentId`. */
  readonly environmentId: string;
  /** Bot ID inside that Environment. */
  readonly botId: string;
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

export interface BotDraftStore {
  get(target: BotDraftTarget): string;
  set(target: BotDraftTarget, next: SetStateAction<string>): void;
  clear(target: BotDraftTarget): void;
  clearScope(scope: AccessScopeCleanup): void;
  clearAll(): void;
  bindAccess(access: TerminalDraftAccessPort): () => void;
  useDraft(
    target: BotDraftTarget,
    options?: UseTerminalDraftOptions,
  ): readonly [string, Dispatch<SetStateAction<string>>];
}

interface DraftAddress {
  readonly key: string;
  readonly scope: RemoteAccessScope;
}

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  if (trimmed === "") return "";
  return readRelayOrigin(trimmed)?.origin ?? trimmed;
}

function resolveTerminalDraft(target: TerminalDraftTarget, view: TerminalDraftView): DraftAddress {
  const origin = normalizeOrigin(target.serviceOrigin);
  const { environmentId } = target;
  const { environmentId: refEnvironmentId, coreId, address } = target.reference;
  return {
    key: JSON.stringify([origin, environmentId, refEnvironmentId, coreId, address, view]),
    scope: { origin, environmentId },
  };
}

function resolveBotDraft(target: BotDraftTarget): DraftAddress {
  const origin = normalizeOrigin(target.serviceOrigin);
  const { environmentId, botId } = target;
  return {
    key: JSON.stringify(["bot", origin, environmentId, botId]),
    scope: { origin, environmentId },
  };
}

const identity = (value: string): string => value;

export function terminalDraftTargetFromLink(link: TerminalLink): TerminalDraftTarget {
  return {
    serviceOrigin: link.service.origin,
    environmentId: link.environmentId,
    reference: link.reference,
  };
}

function createScopedDraftBucket() {
  const store = createKeyedStore<string, string>({ equals: Object.is });
  const scopes = new Map<string, RemoteAccessScope>();
  let boundAccess: TerminalDraftAccessPort | undefined;
  let unlisten: (() => void) | undefined;

  function clearKey(key: string): void {
    scopes.delete(key);
    store.delete(key);
  }

  function write(
    entry: DraftAddress,
    next: SetStateAction<string>,
    accessSignal?: AbortSignal,
  ): void {
    const current = store.get(entry.key) ?? "";
    const value = typeof next === "function" ? next(current) : next;
    if (value === "") {
      clearKey(entry.key);
      return;
    }
    // Fail closed if service origin is empty (un-scoped drafts cannot be cleared on sign-out) or scope is closed.
    if (entry.scope.origin === "" || accessSignal?.aborted || boundAccess?.isClosed(entry.scope)) {
      return;
    }
    scopes.set(entry.key, entry.scope);
    store.set(entry.key, value);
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

  function useEntry(
    entry: DraftAddress,
    options?: UseTerminalDraftOptions,
  ): readonly [string, Dispatch<SetStateAction<string>>] {
    const enabled = options?.enabled ?? true;
    const accessSignal = options?.accessSignal;
    const { key } = entry;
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
      write(entry, next, accessSignal);
    };

    return [draft, setDraft];
  }

  return {
    get: (key: string) => store.get(key) ?? "",
    write,
    clearKey,
    batch: (fn: () => void) => store.batch(fn),
    clearScope,
    clearAll,
    bindAccess,
    useEntry,
  };
}

export function createTerminalDraftStore(): TerminalDraftStore {
  const bucket = createScopedDraftBucket();

  return {
    get: (target, view) => bucket.get(resolveTerminalDraft(target, view).key),
    set: (target, view, next) => bucket.write(resolveTerminalDraft(target, view), next),
    clear: (target, view) => bucket.clearKey(resolveTerminalDraft(target, view).key),
    clearTerminal: (target) => {
      bucket.batch(() => {
        bucket.clearKey(resolveTerminalDraft(target, "terminal").key);
        bucket.clearKey(resolveTerminalDraft(target, "chat").key);
      });
    },
    clearScope: bucket.clearScope,
    clearAll: bucket.clearAll,
    bindAccess: bucket.bindAccess,
    useDraft: (target, view, options) =>
      bucket.useEntry(resolveTerminalDraft(target, view), options),
  };
}

export function createBotDraftStore(): BotDraftStore {
  const bucket = createScopedDraftBucket();

  return {
    get: (target) => bucket.get(resolveBotDraft(target).key),
    set: (target, next) => bucket.write(resolveBotDraft(target), next),
    clear: (target) => bucket.clearKey(resolveBotDraft(target).key),
    clearScope: bucket.clearScope,
    clearAll: bucket.clearAll,
    bindAccess: bucket.bindAccess,
    useDraft: (target, options) => bucket.useEntry(resolveBotDraft(target), options),
  };
}

export const terminalDrafts = createTerminalDraftStore();
export const botDrafts = createBotDraftStore();

export function useTerminalDraft(
  target: TerminalDraftTarget,
  view: TerminalDraftView,
  options?: UseTerminalDraftOptions,
): readonly [string, Dispatch<SetStateAction<string>>] {
  return terminalDrafts.useDraft(target, view, options);
}

export function useBotDraft(
  target: BotDraftTarget,
  options?: UseTerminalDraftOptions,
): readonly [string, Dispatch<SetStateAction<string>>] {
  return botDrafts.useDraft(target, options);
}
