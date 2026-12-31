import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { withTextBack } from "@sigo/conversations/client";
import { createKeyedStore } from "@sigo/state";
import {
  useKeyedStore,
  type AccessScopeCleanup,
  type AccessScopeCoordinator,
  type RemoteAccessScope,
} from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, type Dispatch, type SetStateAction } from "react";

import {
  terminalInputStorage,
  type TerminalInputDraftView,
  type TerminalInputStorage,
} from "./storage/terminal-input-storage.ts";
import type { TerminalLink } from "./terminal-link.ts";
import { inputPaneKey, normalizeServiceOrigin, terminalInputPane } from "./terminal-pane-key.ts";

// Per-terminal and per-Bot draft stores (SIGO-612/613): hold unsent composer text across screen
// unmounts, detail switches, and narrow <-> iPad split resizes, and are cleared synchronously on
// confirmed send, Environment revocation, or Service sign-out. The terminal view's message box
// and Chat view drafts are also kept on the device (SIGO-716, decision 0129 §7) so they survive
// app restarts; stored copies are erased with the scope by `mobileAccess`. Bot drafts stay in memory.

export type TerminalDraftView = TerminalInputDraftView;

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
  /**
   * A conversation of its own: a Side conversation, `NEW_BOT_CONVERSATION`, or that of one Routine hit. None is the
   * Main conversation.
   */
  readonly conversationId?: string | undefined;
  /** `conversationId` is that of a Routine hit, which is in no list of conversations. */
  readonly ofRoutine?: boolean;
}

export interface UseTerminalDraftOptions {
  readonly enabled?: boolean | undefined;
  readonly accessSignal?: AbortSignal | undefined;
}

export type TerminalDraftAccessPort = Pick<AccessScopeCoordinator, "isClosed" | "listen">;

export interface TerminalDraftStore {
  /** The layout can confirm a terminal before its first directory update arrives. */
  startChat(target: TerminalDraftTarget, text: string): void;
  awaitingListing(target: TerminalDraftTarget): boolean;
  markListed(target: TerminalDraftTarget): void;
  get(target: TerminalDraftTarget, view: TerminalDraftView): string;
  set(target: TerminalDraftTarget, view: TerminalDraftView, next: SetStateAction<string>): void;
  clear(target: TerminalDraftTarget, view: TerminalDraftView): void;
  /**
   * Keeps a message that left the Chat field on the device until the returned function is called, so that it is not
   * lost when the system ends the app before it is known to have arrived. A new draft takes its place.
   */
  keepSent(target: TerminalDraftTarget, text: string): () => void;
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
  /** Words typed for a new conversation go with it when its first message gives it an ID. */
  move(from: BotDraftTarget, to: BotDraftTarget): void;
  /** Clears the drafts of the Bot's Side conversations that are not in `kept`. */
  keepConversations(bot: BotDraftTarget, kept: readonly string[]): void;
  clearScope(scope: AccessScopeCleanup): void;
  clearAll(): void;
  bindAccess(access: TerminalDraftAccessPort): () => void;
  useDraft(
    target: BotDraftTarget,
    options?: UseTerminalDraftOptions,
  ): readonly [string, Dispatch<SetStateAction<string>>];
}

/** Device copy of a draft; read once per key and process, written on every change. */
interface DraftPersistence {
  load(): string;
  save(value: string): void;
}

interface DraftAddress {
  readonly key: string;
  readonly scope: RemoteAccessScope;
  readonly persist?: DraftPersistence | undefined;
}

export type TerminalDraftPersistence = Pick<TerminalInputStorage, "loadDraft" | "saveDraft">;

function resolveTerminalDraft(
  target: TerminalDraftTarget,
  view: TerminalDraftView,
  persistence?: TerminalDraftPersistence,
): DraftAddress {
  const pane = terminalInputPane(target);
  return {
    key: `${view}:${inputPaneKey(pane)}`,
    scope: pane.scope,
    persist: persistence && {
      load: () => persistence.loadDraft(pane, view),
      save: (value) => persistence.saveDraft(pane, value, view),
    },
  };
}

function resolveBotDraft(target: BotDraftTarget): DraftAddress {
  const origin = normalizeServiceOrigin(target.serviceOrigin);
  const { environmentId, botId, conversationId, ofRoutine } = target;
  return {
    // The Main conversation keeps the key that the draft of a Bot always had.
    key: JSON.stringify([
      "bot",
      origin,
      environmentId,
      botId,
      ...(ofRoutine ? ["routine"] : []),
      ...(conversationId === undefined ? [] : [conversationId]),
    ]),
    scope: { origin, environmentId },
  };
}

const identity = (value: string): string => value;

function savePersisted(persist: DraftPersistence | undefined, value: string): void {
  try {
    persist?.save(value);
  } catch {
    // The in-memory draft stays authoritative for this process when device storage fails.
  }
}

export function terminalDraftTargetFromLink(link: TerminalLink): TerminalDraftTarget {
  return {
    serviceOrigin: link.service.origin,
    environmentId: link.environmentId,
    reference: link.reference,
  };
}

function createScopedDraftBucket() {
  const store = createKeyedStore<string, string>({ equals: Object.is });
  const scopes = new Map<string, { scope: RemoteAccessScope; unlisted?: boolean }>();
  let boundAccess: TerminalDraftAccessPort | undefined;
  let unlisten: (() => void) | undefined;
  /** Keys whose device copy was already read in this process. */
  const loaded = new Set<string>();
  /** Device copies of the keys seen so far, so key-only paths (access abort) also remove them. */
  const persisters = new Map<string, DraftPersistence>();

  function writable(scope: RemoteAccessScope, accessSignal?: AbortSignal): boolean {
    // Fail closed if service origin is empty (un-scoped drafts cannot be cleared on sign-out) or scope is closed.
    return scope.origin !== "" && !accessSignal?.aborted && !boundAccess?.isClosed(scope);
  }

  /** The draft as it reads now, without writing: the device copy stands in until `hydrate` restores it. */
  function peek(entry: DraftAddress): string {
    const value = store.get(entry.key);
    if (value !== undefined || !entry.persist || loaded.has(entry.key) || !writable(entry.scope))
      return value ?? "";
    try {
      return entry.persist.load();
    } catch {
      // Unreadable device storage starts this pane without a restored draft.
      return "";
    }
  }

  /** Restore the device copy into memory the first time a key is written or shown (never during render). */
  function hydrate(entry: DraftAddress): void {
    if (!entry.persist || loaded.has(entry.key)) return;
    loaded.add(entry.key);
    persisters.set(entry.key, entry.persist);
    if (store.get(entry.key) !== undefined || !writable(entry.scope)) return;
    let value = "";
    try {
      value = entry.persist.load();
    } catch {
      // Unreadable device storage starts this pane without a restored draft.
    }
    if (value === "") return;
    scopes.set(entry.key, { scope: entry.scope });
    store.set(entry.key, value);
  }

  function clearKey(key: string): void {
    loaded.add(key);
    scopes.delete(key);
    store.delete(key);
    savePersisted(persisters.get(key), "");
  }

  function clearEntry(entry: DraftAddress): void {
    if (entry.persist) persisters.set(entry.key, entry.persist);
    clearKey(entry.key);
  }

  function write(
    entry: DraftAddress,
    next: SetStateAction<string>,
    accessSignal?: AbortSignal,
  ): void {
    if (!writable(entry.scope, accessSignal)) return;
    hydrate(entry);
    const current = store.get(entry.key) ?? "";
    const value = typeof next === "function" ? next(current) : next;
    if (value === "") {
      clearEntry(entry);
      return;
    }
    if (!scopes.has(entry.key)) scopes.set(entry.key, { scope: entry.scope });
    store.set(entry.key, value);
    savePersisted(entry.persist, value);
  }

  /** Changes only the device copy, and only while the field is empty. */
  function saveBeside(entry: DraftAddress, value: string): void {
    if (store.get(entry.key) === undefined && writable(entry.scope))
      savePersisted(entry.persist, value);
  }

  function clearScope(scope: AccessScopeCleanup): void {
    const origin = normalizeServiceOrigin(scope.origin);
    store.batch(() => {
      for (const [key, { scope: entry }] of scopes) {
        if (entry.origin !== origin) continue;
        if (scope.kind === "environment" && entry.environmentId !== scope.environmentId) continue;
        scopes.delete(key);
        store.delete(key);
      }
    });
  }

  function clearWhere(matches: (key: string) => boolean): void {
    store.batch(() => {
      for (const key of scopes.keys()) if (matches(key)) clearKey(key);
    });
  }

  /** Forget every in-memory draft; device copies are read again on next use (as after a restart). */
  function clearAll(): void {
    scopes.clear();
    loaded.clear();
    persisters.clear();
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
    const stored = useKeyedStore(store, key, identity, enabled);
    const draft = stored ?? (enabled ? peek(entry) : "");
    const restore = useEffectEvent(() => hydrate(entry));

    useEffect(() => {
      if (enabled) restore();
    }, [enabled, key]);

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
    get: peek,
    scopes,
    write,
    clearEntry,
    saveBeside,
    clearWhere,
    batch: (fn: () => void) => store.batch(fn),
    clearScope,
    clearAll,
    bindAccess,
    useEntry,
  };
}

/**
 * `persistence` keeps the terminal view's draft on the device; without it every draft lives in memory only.
 * Erasing the device copy for a closed scope belongs to the access cleanup (`eraseKeys` in `access-scopes.ts`).
 */
export function createTerminalDraftStore(options?: {
  persistence?: TerminalDraftPersistence | undefined;
}): TerminalDraftStore {
  const bucket = createScopedDraftBucket();
  const persistence = options?.persistence;
  const resolve = (target: TerminalDraftTarget, view: TerminalDraftView) =>
    resolveTerminalDraft(target, view, persistence);
  const chatDraft = (target: TerminalDraftTarget) => bucket.scopes.get(resolve(target, "chat").key);

  return {
    startChat(target, text) {
      bucket.write(resolve(target, "chat"), text);
      const draft = chatDraft(target);
      if (draft) draft.unlisted = true;
    },
    awaitingListing: (target) => chatDraft(target)?.unlisted === true,
    markListed(target) {
      const draft = chatDraft(target);
      if (draft) draft.unlisted = false;
    },
    get: (target, view) => bucket.get(resolve(target, view)),
    set: (target, view, next) => bucket.write(resolve(target, view), next),
    clear: (target, view) => bucket.clearEntry(resolve(target, view)),
    keepSent(target, text) {
      const entry = resolve(target, "chat");
      bucket.saveBeside(entry, text);
      return () => bucket.saveBeside(entry, "");
    },
    clearTerminal: (target) => {
      bucket.batch(() => {
        bucket.clearEntry(resolve(target, "terminal"));
        bucket.clearEntry(resolve(target, "chat"));
      });
    },
    clearScope: bucket.clearScope,
    clearAll: bucket.clearAll,
    bindAccess: bucket.bindAccess,
    useDraft: (target, view, options) => bucket.useEntry(resolve(target, view), options),
  };
}

export function createBotDraftStore(): BotDraftStore {
  const bucket = createScopedDraftBucket();

  return {
    get: (target) => bucket.get(resolveBotDraft(target)),
    set: (target, next) => bucket.write(resolveBotDraft(target), next),
    clear: (target) => bucket.clearEntry(resolveBotDraft(target)),
    clearScope: bucket.clearScope,
    clearAll: bucket.clearAll,
    bindAccess: bucket.bindAccess,
    move(from, to) {
      const words = bucket.get(resolveBotDraft(from));
      bucket.clearEntry(resolveBotDraft(from));
      if (words) bucket.write(resolveBotDraft(to), (current) => withTextBack(current, words));
    },
    keepConversations(bot, kept) {
      const { key } = resolveBotDraft(bot);
      // The key of a Side conversation is the key of its Bot with one more segment.
      const prefix = key.slice(0, -1) + ",";
      const keep = new Set(
        [NEW_BOT_CONVERSATION, ...kept].map(
          (conversationId) => resolveBotDraft({ ...bot, conversationId }).key,
        ),
      );
      const ofRoutines = `${prefix}"routine",`;
      bucket.clearWhere(
        (name) => name.startsWith(prefix) && !name.startsWith(ofRoutines) && !keep.has(name),
      );
    },
    useDraft: (target, options) => bucket.useEntry(resolveBotDraft(target), options),
  };
}

export const terminalDrafts = createTerminalDraftStore({ persistence: terminalInputStorage });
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

/**
 * Forgets what was typed in the Side conversations that a Bot no longer has: one that was deleted,
 * here or on another device, takes its unsent words with it. `kept` is the list as the computer
 * itself gave it; without it nothing is forgotten.
 */
export function useForgetDeletedBotDrafts(
  { serviceOrigin, environmentId, botId }: Omit<BotDraftTarget, "conversationId">,
  kept: readonly string[] | undefined,
): void {
  const ids = kept?.join("\n");
  useEffect(() => {
    if (ids === undefined) return;
    botDrafts.keepConversations({ serviceOrigin, environmentId, botId }, ids.split("\n"));
  }, [serviceOrigin, environmentId, botId, ids]);
}
