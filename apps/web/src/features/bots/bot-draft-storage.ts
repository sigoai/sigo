import { createPersistedStore, createStore, type PersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useState } from "react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import {
  paletteAccountKey,
  paletteOriginKey,
  SIGNED_OUT_PALETTE_ACCOUNT,
  usePaletteAccount,
  type PaletteAccount,
} from "../preferences/palette-account.ts";
import { forgetBotWorkOf } from "./bot-drafts.ts";

// Unsent Bot messages on this device, one per account, Environment and Bot. They survive a reload, so recovering from
// a crashed page loses no text. Sending or deleting the Bot clears its draft; sign-out clears the Service's drafts and
// revocation clears that Environment's. Desktop has Bots without an account: signing in keeps what was typed there, which
// native carries from the store of the signed-out page into the store of the account (`signed_out_drafts.rs`).

const BOT_DRAFT_STORAGE_PREFIX = "sigo:bot-draft:v1:";

const stores = new Map<string, PersistedStore<string>>();
const NO_DRAFT = createStore(() => "");

function draftStore(
  account: PaletteAccount,
  environmentId: string,
  botId: string,
): PersistedStore<string> {
  // Inline template so the storage inventory can read the documented `sigo:bot-draft:v1:*` prefix.
  const name = `sigo:bot-draft:v1:${paletteAccountKey(account)}:${encodeURIComponent(environmentId)}:${encodeURIComponent(botId)}`;
  const existing = stores.get(name);
  if (existing) return existing;
  const store = createPersistedStore({
    key: { name, medium: "localStorage", retention: "service" },
    schema: z.string(),
    storage: localPreferenceStorage,
    defaultValue: "",
  });
  stores.set(name, store);
  if (account.accountId !== SIGNED_OUT_PALETTE_ACCOUNT) {
    takeSignedOutDraft(store, account.origin, environmentId, botId);
  }
  return store;
}

/** What was typed before signing in becomes the draft of the account, unless that has one. */
function takeSignedOutDraft(
  store: PersistedStore<string>,
  origin: string,
  environmentId: string,
  botId: string,
): void {
  const signedOut = draftStore(
    { origin, accountId: SIGNED_OUT_PALETTE_ACCOUNT },
    environmentId,
    botId,
  );
  const typed = signedOut.getState();
  if (!typed || store.getState()) return;
  writeDraft(store, typed);
  writeDraft(signedOut, "");
}

function writeDraft(store: PersistedStore<string>, value: string): void {
  try {
    if (value) store.setState(value);
    else store.clear();
  } catch {
    // Storage rejected the write (private mode or quota); the open composer still holds the text.
  }
}

/** The unsent message of one Bot and its setter. Typed text wins over the stored draft while the account loads. */
export function useBotDraft(
  environmentId: string,
  botId: string,
): readonly [draft: string, setDraft: (value: string) => void] {
  const account = usePaletteAccount();
  const store = account ? draftStore(account, environmentId, botId) : undefined;
  const stored = useStore(store ?? NO_DRAFT, (value) => value);
  const [typed, setTyped] = useState<string>();
  return [
    typed ?? stored,
    (value) => {
      setTyped(value);
      if (store) writeDraft(store, value);
    },
  ];
}

export type BotDraftScope =
  | { readonly kind: "service"; readonly origin: string }
  | { readonly kind: "environment"; readonly origin: string; readonly environmentId: string };

/** Removes the drafts a sign-out or Environment revocation no longer allows on this device. */
export function forgetBotDrafts(scope: BotDraftScope): void {
  forgetBotWorkOf(scope.kind === "environment" ? scope.environmentId : undefined);
  const prefix = BOT_DRAFT_STORAGE_PREFIX + paletteOriginKey(scope.origin);
  try {
    const names = Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index),
    );
    for (const name of names) {
      if (!name?.startsWith(prefix)) continue;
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
