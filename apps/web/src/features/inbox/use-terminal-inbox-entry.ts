import type { InboxEntry, TerminalInbox, TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { terminalInboxEntry } from "./terminal-inbox-entry.ts";

const RETRY_MS = 3_000;

/**
 * What the agent of a terminal on screen last reported. It reads the Inbox that the computer's channel already
 * carries, so it opens no stream; without a channel yet it asks again until the page leaves. Undefined until the Inbox
 * has arrived, null when it has nothing about the terminal.
 */
export function useTerminalInboxEntry(
  client: EnvironmentClient,
  reference: TerminalReference,
): InboxEntry | null | undefined {
  const [current, setCurrent] = useState<{
    readonly client: EnvironmentClient;
    readonly inbox: TerminalInbox;
  }>();
  useEffect(() => {
    let left = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function follow() {
      client.channel().then(
        (channel) => {
          if (left) return;
          stop = channel.followInbox(({ value }) => {
            // While the link is down the last report stands.
            if (value) setCurrent({ client, inbox: value });
          });
        },
        () => {
          // The page says why there is no channel; approval or a new link can still bring one.
          if (!left) timer = setTimeout(follow, RETRY_MS);
        },
      );
    }
    follow();
    return () => {
      left = true;
      stop?.();
      clearTimeout(timer);
    };
  }, [client]);
  if (current?.client !== client) return undefined;
  return terminalInboxEntry(current.inbox, reference) ?? null;
}
