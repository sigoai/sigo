import { createStore, type ManagedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

// Work on a Bot that is not saved: Rules, Memory, a skill, a routine. It outlives the panel and the Bot page (decision
// 0203), but not the document: what a Bot knows is private to its computer, so it is never written to this device.

export interface BotReference {
  readonly environmentId: string;
  readonly botId: string;
}

interface Entry<Value> extends BotReference {
  readonly id: string;
  readonly value: Value;
}

/** One kind of unsaved work: at most one value for each Bot and `id`. */
export type BotDrafts<Value> = ManagedStore<readonly Entry<Value>[]>;

const forgetters = new Set<(isGone: (bot: BotReference) => boolean) => void>();

function isOf(entry: BotReference, { environmentId, botId }: BotReference) {
  return entry.environmentId === environmentId && entry.botId === botId;
}

export function createBotDrafts<Value>(): BotDrafts<Value> {
  const drafts: BotDrafts<Value> = createStore<readonly Entry<Value>[]>(() => [], {
    register: true,
  });
  forgetters.add((isGone) => drafts.setState((all) => all.filter((entry) => !isGone(entry)), true));
  return drafts;
}

export function readBotDraft<Value>(drafts: BotDrafts<Value>, bot: BotReference, id: string) {
  return drafts.getState().find((entry) => entry.id === id && isOf(entry, bot))?.value;
}

/** `undefined` forgets the draft. */
export function writeBotDraft<Value>(
  drafts: BotDrafts<Value>,
  bot: BotReference,
  id: string,
  value: Value | undefined,
): void {
  drafts.setState((all) => {
    const others = all.filter((entry) => !(entry.id === id && isOf(entry, bot)));
    return value === undefined ? others : [...others, { ...bot, id, value }];
  }, true);
}

export function useStoredBotDraft<Value>(
  drafts: BotDrafts<Value>,
  bot: BotReference,
  id: string,
): Value | undefined {
  return useStore(drafts, (all) => all.find((entry) => entry.id === id && isOf(entry, bot))?.value);
}

/** The Bot was deleted, and its unsaved work with it. */
export function forgetBotWork(bot: BotReference): void {
  for (const forget of forgetters) forget((entry) => isOf(entry, bot));
}

/** A revocation takes the unsaved work of that computer; a sign-out, without one, takes it all. */
export function forgetBotWorkOf(environmentId: string | undefined): void {
  for (const forget of forgetters) {
    forget((entry) => environmentId === undefined || entry.environmentId === environmentId);
  }
}
