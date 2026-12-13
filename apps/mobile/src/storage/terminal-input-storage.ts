import {
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "@sigo/state/react";
import SQLiteStorage from "expo-sqlite/kv-store";
import { z } from "zod";

import {
  inputPaneKey,
  normalizeScope,
  normalizeScopeCleanup,
  type TerminalInputPane,
} from "../terminal-pane-key.ts";

export type { TerminalInputPane } from "../terminal-pane-key.ts";

// Per-pane message box and Chat view drafts and send history on this device (decision 0129 §7). All hold prompt text,
// so they are scope-retained: erased fail-closed with their Service or Environment through `mobileAccess`, never kept
// as device preferences.

/** Which composer of a pane a draft belongs to: the terminal view's message box or the Chat view's composer. */
export type TerminalInputDraftView = "terminal" | "chat";

export const TERMINAL_DRAFT_PREFIX = "sigo.terminal-draft.v1.";
export const CHAT_DRAFT_PREFIX = "sigo.chat-draft.v1.";
const DRAFT_PREFIXES: Record<TerminalInputDraftView, string> = {
  terminal: TERMINAL_DRAFT_PREFIX,
  chat: CHAT_DRAFT_PREFIX,
};
export const TERMINAL_HISTORY_PREFIX = "sigo.terminal-history.v1.";
/** Every key family stored per pane. */
const PANE_PREFIXES = [TERMINAL_DRAFT_PREFIX, CHAT_DRAFT_PREFIX, TERMINAL_HISTORY_PREFIX];
/** Sends kept per pane; the oldest is evicted first. */
export const MAX_TERMINAL_HISTORY_ENTRIES = 50;
/** Upper bound for one pane's serialized history; oldest entries are evicted first to stay under it. */
export const MAX_TERMINAL_HISTORY_BYTES = 256 * 1024;
/** Drafts or sends longer than this (UTF-16 code units) are not persisted. */
export const MAX_TERMINAL_INPUT_LENGTH = 128 * 1024;

export interface TerminalInputKvStorage {
  getAllKeys(): string[];
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const defaultStorage: TerminalInputKvStorage = {
  getAllKeys: () => SQLiteStorage.getAllKeysSync(),
  getItem: (key) => SQLiteStorage.getItemSync(key),
  setItem: (key, value) => SQLiteStorage.setItemSync(key, value),
  removeItem: (key) => SQLiteStorage.removeItemSync(key),
};

const historySchema = z
  .array(z.string().min(1).max(MAX_TERMINAL_INPUT_LENGTH))
  .max(MAX_TERMINAL_HISTORY_ENTRIES);

const encoder = new TextEncoder();

function scopePrefix(prefix: string, cleanup: AccessScopeCleanup): string {
  const scope = normalizeScopeCleanup(cleanup);
  return scope.kind === "service"
    ? `${prefix}${remoteAccessStoragePrefix(scope.origin)}`
    : `${prefix}${remoteAccessStorageKey(scope)}:`;
}

function paneKey(prefix: string, pane: TerminalInputPane): string {
  return `${prefix}${inputPaneKey(pane)}`;
}

function readPaneSuffix(suffix: string): { coreId: string; address: string } | undefined {
  const [coreId, address, extra] = suffix.split(":");
  if (!coreId || !address || extra !== undefined) return undefined;
  try {
    return { coreId: decodeURIComponent(coreId), address: decodeURIComponent(address) };
  } catch {
    // A malformed key cannot name a pane; it is left for scope erasure.
    return undefined;
  }
}

function removeAll(storage: TerminalInputKvStorage, keys: readonly string[]): void {
  let failure: { error: unknown } | undefined;
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

function boundHistory(entries: string[]): string {
  let kept = entries.slice(-MAX_TERMINAL_HISTORY_ENTRIES);
  let serialized = JSON.stringify(kept);
  while (kept.length > 1 && encoder.encode(serialized).byteLength > MAX_TERMINAL_HISTORY_BYTES) {
    kept = kept.slice(1);
    serialized = JSON.stringify(kept);
  }
  return serialized;
}

export interface TerminalInputStorage {
  loadDraft(pane: TerminalInputPane, view?: TerminalInputDraftView): string;
  /** Saves the draft, or removes it when empty or too long to keep. */
  saveDraft(pane: TerminalInputPane, draft: string, view?: TerminalInputDraftView): void;
  /** Sends for this pane, newest first. */
  loadHistory(pane: TerminalInputPane): readonly string[];
  /** Records one confirmed send; an immediate repeat of the newest entry is not added again. */
  appendHistory(pane: TerminalInputPane, text: string): void;
  /** Removes the drafts and history of a closed pane. */
  forgetPane(pane: TerminalInputPane): void;
  /** Panes in this scope that have a stored draft (of either view) or history. */
  listPanes(scope: RemoteAccessScope): readonly TerminalInputPane[];
  /** Fail-closed erasure for a closed Service or Environment scope; throws on any deletion failure. */
  erase(scope: AccessScopeCleanup): void;
}

export function createTerminalInputStorage(
  storage: TerminalInputKvStorage = defaultStorage,
): TerminalInputStorage {
  function loadHistory(pane: TerminalInputPane): string[] {
    const key = paneKey(TERMINAL_HISTORY_PREFIX, pane);
    const raw = storage.getItem(key);
    if (raw === null) return [];
    try {
      const parsed = historySchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // Unreadable JSON is dropped below, like a record that fails validation.
    }
    storage.removeItem(key);
    return [];
  }

  return {
    loadDraft(pane, view = "terminal") {
      const raw = storage.getItem(paneKey(DRAFT_PREFIXES[view], pane));
      return raw !== null && raw.length <= MAX_TERMINAL_INPUT_LENGTH ? raw : "";
    },
    saveDraft(pane, draft, view = "terminal") {
      const key = paneKey(DRAFT_PREFIXES[view], pane);
      if (draft === "" || draft.length > MAX_TERMINAL_INPUT_LENGTH) storage.removeItem(key);
      else storage.setItem(key, draft);
    },
    loadHistory: (pane) => loadHistory(pane).toReversed(),
    appendHistory(pane, text) {
      if (text === "" || text.length > MAX_TERMINAL_INPUT_LENGTH) return;
      const entries = loadHistory(pane);
      if (entries.at(-1) === text) return;
      storage.setItem(paneKey(TERMINAL_HISTORY_PREFIX, pane), boundHistory([...entries, text]));
    },
    forgetPane(pane) {
      removeAll(
        storage,
        PANE_PREFIXES.map((prefix) => paneKey(prefix, pane)),
      );
    },
    listPanes(scope) {
      const normalized = normalizeScope(scope);
      const prefixes = PANE_PREFIXES.map((prefix) =>
        scopePrefix(prefix, { kind: "environment", ...normalized }),
      );
      const panes = new Map<string, TerminalInputPane>();
      for (const key of storage.getAllKeys()) {
        const prefix = prefixes.find((candidate) => key.startsWith(candidate));
        if (prefix === undefined) continue;
        const suffix = key.slice(prefix.length);
        const pane = readPaneSuffix(suffix);
        if (pane) panes.set(suffix, { scope: normalized, ...pane });
      }
      return [...panes.values()];
    },
    erase(scope) {
      const prefixes = PANE_PREFIXES.map((prefix) => scopePrefix(prefix, scope));
      removeAll(
        storage,
        storage.getAllKeys().filter((key) => prefixes.some((prefix) => key.startsWith(prefix))),
      );
    },
  };
}

export const terminalInputStorage = createTerminalInputStorage();
