import { createOutgoingMessages, type OutgoingMessages } from "@sigo/bots/client";
import type { RemoteAccessScope } from "@sigo/state/react";

import { botOutgoingStorage, type BotOutgoingStorage } from "../storage/bot-outgoing-storage.ts";
import type { TerminalDraftAccessPort } from "../terminal-drafts.ts";
import { normalizeScope, normalizeScopeCleanup } from "../terminal-pane-key.ts";

// Messages to a Bot that its computer has not confirmed. They are on the phone until then, so that none is lost when the
// system ends the app between `Send` and the answer. `mobileAccess` erases them with their Service or computer.

export interface BotOutgoing {
  /** The same store for as long as this phone may reach the computer. */
  readonly of: (serviceOrigin: string, environmentId: string, botId: string) => OutgoingMessages;
  /** The Bots of a computer that this phone keeps messages for. */
  readonly botsWithKept: (serviceOrigin: string, environmentId: string) => readonly string[];
  /** How many messages are deleted when this phone signs out of a Service. */
  readonly countKept: (serviceOrigin: string) => number;
  /** Forgets the messages to every computer this phone loses access to. Their copies on the phone are erased apart. */
  readonly bindAccess: (access: TerminalDraftAccessPort) => () => void;
}

export function createBotOutgoing(storage: BotOutgoingStorage): BotOutgoing {
  const kept = new Map<
    string,
    { readonly scope: RemoteAccessScope; readonly messages: OutgoingMessages }
  >();
  let access: TerminalDraftAccessPort | undefined;
  const isClosed = (scope: RemoteAccessScope) => access?.isClosed(scope) === true;
  return {
    of(serviceOrigin, environmentId, botId) {
      const scope = normalizeScope({ origin: serviceOrigin, environmentId });
      const key = JSON.stringify([scope.origin, environmentId, botId]);
      const known = kept.get(key);
      if (known) return known.messages;
      const { read, write, remove } = storage.of(scope, botId);
      const messages = createOutgoingMessages({
        // A page that is still drawn after access ended keeps nothing on the phone.
        read: () => (isClosed(scope) ? null : read()),
        write(raw) {
          if (isClosed(scope)) throw new Error("This phone may no longer keep messages.");
          write(raw);
        },
        remove,
      });
      kept.set(key, { scope, messages });
      return messages;
    },
    botsWithKept: (serviceOrigin, environmentId) =>
      storage
        .kept(serviceOrigin)
        .flatMap((each) => (each.environmentId === environmentId ? each.botId : [])),
    countKept: (serviceOrigin) =>
      storage.kept(serviceOrigin).reduce((total, { count }) => total + count, 0),
    bindAccess(port) {
      access = port;
      return port.listen((written, environments, staleOnly) => {
        const closed = normalizeScopeCleanup(written);
        const stale = environments.map((environment) => normalizeScope(environment));
        for (const [key, { scope, messages }] of kept) {
          const gone = staleOnly
            ? stale.some(
                ({ origin, environmentId }) =>
                  origin === scope.origin && environmentId === scope.environmentId,
              )
            : closed.origin === scope.origin &&
              (closed.kind === "service" || closed.environmentId === scope.environmentId);
          if (!gone) continue;
          messages.forget();
          kept.delete(key);
        }
      });
    },
  };
}

export const botOutgoing = createBotOutgoing(botOutgoingStorage);
