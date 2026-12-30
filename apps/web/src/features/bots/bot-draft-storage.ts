import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { createPersistedStore, createStore, type PersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useEffect, useState } from "react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import {
  paletteAccountKey,
  paletteOriginKey,
  usePaletteAccount,
  type PaletteAccount,
} from "../preferences/palette-account.ts";
import { forgetBotWorkOf } from "./bot-drafts.ts";

// Unsent Bot messages on this device, one per account, Environment, Bot and conversation. They survive a reload, so
// recovering from a crashed page loses no text. Sending or deleting the Bot clears its draft; sign-out clears the
// Service's drafts and revocation clears that Environment's.

/** Both versions are in use: v1 holds the draft of the Main conversation, v2 those of Side conversations. */
const BOT_DRAFT_STORAGE_PREFIXES = ["sigo:bot-draft:v1:", "sigo:bot-draft:v2:"];

const stores = new Map<string, PersistedStore<string>>();
const NO_DRAFT = createStore(() => "");

function draftStore(
  account: PaletteAccount,
  environmentId: string,
  botId: string,
  conversation: string | undefined,
): PersistedStore<string> {
  const bot = `${paletteAccountKey(account)}:${encodeURIComponent(environmentId)}:${encodeURIComponent(botId)}`;
  return conversation === undefined ? mainDraftStore(bot) : sideDraftStore(bot, conversation);
}

// One function for each key, so that the storage inventory can read both prefixes. The Main conversation keeps the key
// that a Bot's draft always had.
function mainDraftStore(bot: string): PersistedStore<string> {
  const mainName = `sigo:bot-draft:v1:${bot}`;
  const existing = stores.get(mainName);
  if (existing) return existing;
  const store = createPersistedStore({
    key: { name: mainName, medium: "localStorage", retention: "service" },
    schema: z.string(),
    storage: localPreferenceStorage,
    defaultValue: "",
  });
  stores.set(mainName, store);
  return store;
}

function sideDraftStore(bot: string, conversation: string): PersistedStore<string> {
  const sideName = `sigo:bot-draft:v2:${bot}:${encodeURIComponent(conversation)}`;
  const existing = stores.get(sideName);
  if (existing) return existing;
  const store = createPersistedStore({
    key: { name: sideName, medium: "localStorage", retention: "service" },
    schema: z.string(),
    storage: localPreferenceStorage,
    defaultValue: "",
  });
  stores.set(sideName, store);
  return store;
}

function writeDraft(store: PersistedStore<string>, value: string): void {
  try {
    if (value) store.setState(value);
    else store.clear();
  } catch {
    // Storage rejected the write (private mode or quota); the open composer still holds the text.
  }
}

/**
 * The unsent message of one conversation of a Bot and its setter: of the Main conversation when no
 * conversation is named. Typed text wins over the stored draft while the account loads.
 */
export function useBotDraft(
  environmentId: string,
  botId: string,
  conversation?: string,
): readonly [draft: string, setDraft: (value: string) => void] {
  const account = usePaletteAccount();
  const store = account ? draftStore(account, environmentId, botId, conversation) : undefined;
  const stored = useStore(store ?? NO_DRAFT, (value) => value);
  // What was typed belongs to the conversation it was typed in.
  const place = JSON.stringify([environmentId, botId, conversation ?? null]);
  const [typed, setTyped] = useState<{ readonly place: string; readonly text: string }>();
  return [
    typed?.place === place ? typed.text : stored,
    (value) => {
      setTyped({ place, text: value });
      if (store) writeDraft(store, value);
    },
  ];
}

/**
 * Forgets what was typed in the Side conversations that a Bot no longer has: a conversation that was deleted, here or
 * on another device, takes its unsent words with it. `kept` is the list as the computer itself gave it, so nothing is
 * forgotten on a guess; without it nothing is forgotten.
 */
export function useForgetDeletedBotDrafts(
  environmentId: string,
  botId: string,
  kept: readonly (string | undefined)[] | undefined,
): void {
  const account = usePaletteAccount();
  const accountKey = account && paletteAccountKey(account);
  const keptIds = kept?.filter((id) => id !== undefined).join("\n");
  useEffect(() => {
    if (accountKey === undefined || keptIds === undefined) return;
    const prefix = `sigo:bot-draft:v2:${accountKey}:${encodeURIComponent(environmentId)}:${encodeURIComponent(botId)}:`;
    const keep = new Set([NEW_BOT_CONVERSATION, ...keptIds.split("\n")].map(encodeURIComponent));
    try {
      const names = new Set([
        ...Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)),
        ...stores.keys(),
      ]);
      for (const name of names) {
        if (!name?.startsWith(prefix) || keep.has(name.slice(prefix.length))) continue;
        const store = stores.get(name);
        if (store) store.clear();
        else localStorage.removeItem(name);
      }
    } catch {
      // Storage that cannot be listed has nothing to clean up.
    }
  }, [accountKey, environmentId, botId, keptIds]);
}

export type BotDraftScope =
  | { readonly kind: "service"; readonly origin: string }
  | { readonly kind: "environment"; readonly origin: string; readonly environmentId: string };

/** Removes the drafts a sign-out or Environment revocation no longer allows on this device. */
export function forgetBotDrafts(scope: BotDraftScope): void {
  forgetBotWorkOf(scope.kind === "environment" ? scope.environmentId : undefined);
  const prefixes = BOT_DRAFT_STORAGE_PREFIXES.map(
    (version) => version + paletteOriginKey(scope.origin),
  );
  try {
    // A draft that this page holds is forgotten too when storage no longer names it.
    const names = new Set([
      ...Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)),
      ...stores.keys(),
    ]);
    for (const name of names) {
      const prefix = prefixes.find((candidate) => name?.startsWith(candidate));
      if (!name || !prefix) continue;
      const [, environmentId] = name.slice(prefix.length).split(":");
      if (scope.kind === "environment" && environmentId !== encodeURIComponent(scope.environmentId))
        continue;
      const store = stores.get(name);
      if (store) store.clear();
      else localStorage.removeItem(name);
    }
  } catch {
    // Storage that cannot be listed has nothing to clean up.
  }
}
