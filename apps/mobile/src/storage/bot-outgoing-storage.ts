import { countKept, type OutgoingStorage } from "@sigo/bots/client";
import {
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "@sigo/state/react";
import SQLiteStorage from "expo-sqlite/kv-store";

import {
  normalizeScope,
  normalizeScopeCleanup,
  normalizeServiceOrigin,
} from "../terminal-pane-key.ts";
import type { TerminalInputKvStorage } from "./terminal-input-storage.ts";

// Messages to a Bot that its computer has not confirmed, one key for each Bot. They hold what a person wrote, so they
// are scope-retained: erased fail-closed with their Service or Environment through `mobileAccess`.

export const BOT_OUTGOING_PREFIX = "sigo.bot-outgoing.v1.";

export interface BotOutgoingStorage {
  readonly of: (scope: RemoteAccessScope, botId: string) => OutgoingStorage;
  /** What is stored for the Bots of a Service, by computer and Bot. Empty when the phone cannot be read. */
  readonly kept: (
    origin: string,
  ) => readonly {
    readonly environmentId: string;
    readonly botId: string;
    readonly count: number;
  }[];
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
    kept(origin) {
      const prefix =
        BOT_OUTGOING_PREFIX + remoteAccessStoragePrefix(normalizeServiceOrigin(origin));
      try {
        return storage.getAllKeys().flatMap((key) => {
          if (!key.startsWith(prefix)) return [];
          const [environmentId, botId] = key
            .slice(prefix.length)
            .split(":")
            .map(decodeURIComponent);
          const count = countKept(storage.getItem(key));
          return environmentId && botId && count > 0 ? [{ environmentId, botId, count }] : [];
        });
      } catch {
        // A phone whose storage cannot be read keeps nothing that could be sent.
        return [];
      }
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
