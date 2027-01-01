import type { OutgoingStorage } from "@sigo/bots/client";
import {
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "@sigo/state/react";
import SQLiteStorage from "expo-sqlite/kv-store";

import { normalizeScope, normalizeScopeCleanup } from "../terminal-pane-key.ts";
import type { TerminalInputKvStorage } from "./terminal-input-storage.ts";

// Messages to a Bot that its computer has not confirmed, one key for each Bot. They hold what a person wrote, so they
// are scope-retained: erased fail-closed with their Service or Environment through `mobileAccess`.

export const BOT_OUTGOING_PREFIX = "sigo.bot-outgoing.v1.";

export interface BotOutgoingStorage {
  readonly of: (scope: RemoteAccessScope, botId: string) => OutgoingStorage;
  /** Throws on any deletion failure. */
  readonly erase: (scope: AccessScopeCleanup) => void;
}

const defaultStorage: TerminalInputKvStorage = {
  getAllKeys: () => SQLiteStorage.getAllKeysSync(),
  getItem: (key) => SQLiteStorage.getItemSync(key),
  setItem: (key, value) => SQLiteStorage.setItemSync(key, value),
  removeItem: (key) => SQLiteStorage.removeItemSync(key),
};

export function createBotOutgoingStorage(
  storage: TerminalInputKvStorage = defaultStorage,
): BotOutgoingStorage {
  return {
    of(scope, botId) {
      const environment = remoteAccessStorageKey(normalizeScope(scope));
      const key = `${BOT_OUTGOING_PREFIX}${environment}:${encodeURIComponent(botId)}`;
      return {
        read: () => storage.getItem(key),
        write: (raw) => storage.setItem(key, raw),
        remove: () => storage.removeItem(key),
      };
    },
    erase(written) {
      const scope = normalizeScopeCleanup(written);
      const prefix =
        BOT_OUTGOING_PREFIX +
        (scope.kind === "service"
          ? remoteAccessStoragePrefix(scope.origin)
          : `${remoteAccessStorageKey(scope)}:`);
      let failure: { readonly error: unknown } | undefined;
      for (const key of storage.getAllKeys()) {
        if (!key.startsWith(prefix)) continue;
        try {
          storage.removeItem(key);
        } catch (error) {
          failure ??= { error };
        }
      }
      if (failure) throw failure.error;
    },
  };
}

export const botOutgoingStorage = createBotOutgoingStorage();
