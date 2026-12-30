import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { withTextBack } from "@sigo/conversations/client";
import {
  createPersistedStore,
  createStore,
  type ManagedStore,
  type PersistedStore,
} from "@sigo/state";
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

/** The scopes whose drafts were forgotten, in order. A page that was drawn before that stores nothing more. */
const forgotten: BotDraftScope[] = [];
const timesForgotten = (origin: string, environmentId: string) =>
  forgotten.filter(
    (scope) =>
      scope.origin === origin &&
      (scope.kind === "service" || scope.environmentId === environmentId),
  ).length;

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

/** A new draft, or what becomes of the one that is there when the words arrive. */
type NextDraft = string | ((current: string) => string);

/** The unsent messages of a Bot's page. `write` and `move` also reach a conversation that is not open. */
export interface BotPageDrafts {
  readonly storeOf: (conversation: string | undefined) => PersistedStore<string> | undefined;
  /** What was typed on this page, by conversation. It wins over what is stored. */
  readonly typed: ManagedStore<Readonly<Record<string, string>>>;
  readonly write: (conversation: string | undefined, next: NextDraft) => void;
  readonly move: (from: string, to: string) => void;
}

/** Main has no name in the address, and no ID is empty. */
const placeOf = (conversation: string | undefined) => conversation ?? "";

/** The drafts of the page of one Bot. Another Bot is another page. */
export function useBotDrafts(environmentId: string, botId: string): BotPageDrafts {
  const account = usePaletteAccount();
  const [typed] = useState(() => createStore<Readonly<Record<string, string>>>(() => ({})));
  const storeOf = (conversation: string | undefined) =>
    account && draftStore(account, environmentId, botId, conversation);
  const drawn = account && timesForgotten(account.origin, environmentId);
  const read = (conversation: string | undefined) =>
    typed.getState()[placeOf(conversation)] ?? storeOf(conversation)?.getState() ?? "";
  function write(conversation: string | undefined, next: NextDraft) {
    const text = typeof next === "string" ? next : next(read(conversation));
    typed.setState({ [placeOf(conversation)]: text });
    // Words can come back from a message that failed after the sign-out.
    if (!account || timesForgotten(account.origin, environmentId) !== drawn) return;
    writeDraft(draftStore(account, environmentId, botId, conversation), text);
  }
  return {
    storeOf,
    typed,
    write,
    move(from, to) {
      const words = read(from);
      write(from, "");
      if (words) write(to, (current) => withTextBack(current, words));
    },
  };
}

/**
 * The unsent message of one conversation of a Bot and its setter: of the Main conversation when no
 * conversation is named. Typed text wins over the stored draft while the account loads.
 */
export function useBotDraft(
  { storeOf, typed, write }: BotPageDrafts,
  conversation?: string,
): readonly [draft: string, setDraft: (next: NextDraft) => void] {
  const stored = useStore(storeOf(conversation) ?? NO_DRAFT, (value) => value);
  const words = useStore(typed, (all) => all[placeOf(conversation)]);
  // The setter stays with the conversation that it was made for.
  return [words ?? stored, (next) => write(conversation, next)];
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
  forgotten.push(scope);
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
