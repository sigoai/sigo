import { createConversationsClient, type ConversationsClient } from "@sigo/conversations/client";
import type { ConversationEntry } from "@sigo/conversations/contract";
import { createStore } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { webAccess } from "../security/access-scopes.ts";

/** A question that is answered or leaves the page closes its conversation soon after. */
const CLOSE_DELAY_MS = 5_000;
const READ_TIMEOUT_MS = 10_000;

const readers = new WeakMap<EnvironmentClient, ConversationsClient>();

/** Conversations of a computer that is already connected; reading them never connects one. */
export function backgroundConversations(client: EnvironmentClient): ConversationsClient {
  const existing = readers.get(client);
  if (existing) return existing;
  const conversations = createConversationsClient({
    rpc: client.connectedRpc,
    closeDelayMs: CLOSE_DELAY_MS,
  });
  readers.set(client, conversations);
  if (client.access) webAccess.track(client.access, () => conversations.dispose());
  return conversations;
}

/** `entries` is absent when the agent has no conversation that can be read. */
interface Reading {
  readonly loading: boolean;
  readonly entries?: readonly ConversationEntry[] | undefined;
}

export function terminalKey({ environmentId, coreId, terminalId }: TerminalReference): string {
  return JSON.stringify([environmentId, coreId, terminalId]);
}

/** Reads the conversations of agents that wait, because only they say what the options are. */
export function createQuestionReader(
  conversationsOf: (environmentId: string) => Pick<ConversationsClient, "watch"> | undefined,
) {
  const store = createStore((): { readonly readings: ReadonlyMap<string, Reading> } => ({
    readings: new Map(),
  }));
  const watched = new Map<string, () => void>();

  function put(key: string, reading: Reading | undefined) {
    const readings = new Map(store.getState().readings);
    if (reading) readings.set(key, reading);
    else readings.delete(key);
    store.setState({ readings });
  }

  return {
    store,
    /** Follows exactly these agents from now on. */
    follow(references: readonly TerminalReference[]) {
      const wanted = new Map(references.map((reference) => [terminalKey(reference), reference]));
      for (const [key, stop] of watched) {
        if (wanted.has(key)) continue;
        watched.delete(key);
        stop();
        put(key, undefined);
      }
      for (const [key, reference] of wanted) {
        const conversations = watched.has(key)
          ? undefined
          : conversationsOf(reference.environmentId);
        if (!conversations) continue;
        watched.set(
          key,
          conversations.watch(reference, (state) =>
            put(key, {
              loading: state.status === "loading",
              ...(state.status === "open" && { entries: state.entries }),
            }),
          ),
        );
      }
    },
    /** The conversation as it is now; undefined when it cannot be read in time. */
    async read(reference: TerminalReference): Promise<readonly ConversationEntry[] | undefined> {
      const conversations = conversationsOf(reference.environmentId);
      if (!conversations) return undefined;
      let stop: (() => void) | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise((resolve) => {
          timer = setTimeout(() => resolve(undefined), READ_TIMEOUT_MS);
          stop = conversations.watch(reference, (state) => {
            if (state.status !== "loading")
              resolve(state.status === "open" ? state.entries : undefined);
          });
        });
      } finally {
        clearTimeout(timer);
        stop?.();
      }
    },
  };
}
