import { countKept, createOutgoingMessages, type OutgoingMessages } from "@sigo/bots/client";
import { remoteAccessStorageKey, remoteAccessStoragePrefix } from "@sigo/state/react";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import type { BotDraftScope } from "./bot-draft-storage.ts";

// Messages to a Bot that its computer has not confirmed, one key for each Bot. They survive a reload, so that none is
// lost between `Send` and the answer. Sign-out clears those of the Service and revocation those of the Environment.

const BOT_OUTGOING_PREFIX = "sigo:bot-outgoing:v1:";

const stores = new Map<string, OutgoingMessages>();
const watchers = new Set<() => void>();

function changed(): void {
  for (const watcher of watchers) watcher();
}

/** Tells when a message of any Bot is kept or goes, in this window or in another one. */
export function watchKeptMessages(watcher: () => void): () => void {
  watchers.add(watcher);
  window.addEventListener("storage", watcher);
  return () => {
    watchers.delete(watcher);
    window.removeEventListener("storage", watcher);
  };
}

/** Runs `work` in one tab at a time. A tab that closes or crashes gives the name free. */
async function aloneInBrowser(name: string, work: () => Promise<void>): Promise<boolean> {
  // Without locks two tabs may send the same message, and the computer stores it once.
  if (!navigator.locks) {
    await work();
    return true;
  }
  return navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await work();
    return true;
  });
}

/** The same store for as long as the document may keep it, so that a page that opens again finds what is on its way. */
export function botOutgoing(
  origin: string,
  environmentId: string,
  botId: string,
): OutgoingMessages {
  const scope = remoteAccessStorageKey({ origin, environmentId });
  const name = `${BOT_OUTGOING_PREFIX}${scope}:${encodeURIComponent(botId)}`;
  const known = stores.get(name);
  if (known) return known;
  const store = createOutgoingMessages({
    read: () => localPreferenceStorage.getItem(name),
    write: (raw) => {
      localPreferenceStorage.setItem(name, raw);
      changed();
    },
    remove: () => {
      localPreferenceStorage.removeItem(name);
      changed();
    },
    subscribe: (listener) =>
      localPreferenceStorage.subscribe?.(name, listener) ?? (() => undefined),
    alone: (conversationId, work) => aloneInBrowser(`${name}:${conversationId}`, work),
  });
  stores.set(name, store);
  return store;
}

/** What is stored for the Bots of a Service, by computer and Bot. */
function keptKeys(
  origin: string,
): readonly { name: string; environmentId: string; botId: string }[] {
  const prefix = BOT_OUTGOING_PREFIX + remoteAccessStoragePrefix(origin);
  try {
    return Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index),
    ).flatMap((name) => {
      if (!name?.startsWith(prefix)) return [];
      const [environmentId, botId] = name.slice(prefix.length).split(":").map(decodeURIComponent);
      return environmentId && botId ? [{ name, environmentId, botId }] : [];
    });
  } catch {
    // Storage that cannot be listed keeps nothing.
    return [];
  }
}

/** The Bots of a computer that this browser keeps messages for. */
export function botsWithKeptMessages(origin: string, environmentId: string): readonly string[] {
  return keptKeys(origin).flatMap((each) =>
    each.environmentId === environmentId ? each.botId : [],
  );
}

/** The computers that this browser keeps messages for. */
export function computersWithKeptMessages(origin: string): readonly string[] {
  return [...new Set(keptKeys(origin).map(({ environmentId }) => environmentId))];
}

/** How many messages are deleted when this browser signs out of a Service. */
export function countKeptMessages(origin: string): number {
  return keptKeys(origin).reduce(
    (count, { name }) => count + countKept(localStorage.getItem(name)),
    0,
  );
}

/** Forgets the messages that a sign-out or a revocation no longer allows on this device. */
export function forgetBotOutgoing(scope: BotDraftScope): void {
  const prefix =
    BOT_OUTGOING_PREFIX +
    (scope.kind === "service"
      ? remoteAccessStoragePrefix(scope.origin)
      : `${remoteAccessStorageKey(scope)}:`);
  for (const [name, store] of stores) {
    if (!name.startsWith(prefix)) continue;
    store.forget();
    stores.delete(name);
  }
  try {
    const names = Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index),
    );
    for (const name of names) if (name?.startsWith(prefix)) localStorage.removeItem(name);
  } catch {
    // Storage that cannot be listed has nothing to clean up.
  }
  changed();
}
