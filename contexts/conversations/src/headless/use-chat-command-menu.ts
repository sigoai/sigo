import {
  agentCommandMenu,
  newerAgentCommands,
  readsAgentCommands,
  type AgentCommandMenu,
  type AgentCommandTrigger,
  type AgentCommandWords,
} from "@sigo/commands/agent";
import type { ChatCommand } from "@sigo/daemon-protocol";
import { useEffect, useState } from "react";

import type { ChatCommandList, ChatTerminal } from "../client/chat-terminal.ts";

/** The agent's commands and skills after `/` or `$` (decision 0204): the rows, or one line in their place. */
export interface ChatCommandMenu extends Pick<AgentCommandMenu<ChatCommand>, "label" | "groups"> {
  /** Undefined with rows; `retry` only when reading the list again may help. */
  readonly status:
    | (Omit<AgentCommandWords, "retry"> & { readonly retry: (() => void) | undefined })
    | undefined;
}

/** The menu for `trigger`; undefined when the word is plain text, and for a terminal without a list. */
export function useChatCommandMenu(
  chat: ChatTerminal | undefined,
  /** The agent and the folder: another one in this terminal has another list. */
  owner: string,
  trigger: AgentCommandTrigger | undefined,
): ChatCommandMenu | undefined {
  const [kept, setKept] = useState<{
    readonly chat: ChatTerminal;
    readonly owner: string;
    readonly list: ChatCommandList;
  }>();
  const [attempt, setAttempt] = useState(0);
  const list = kept?.chat === chat && kept?.owner === owner ? kept?.list : undefined;
  // Read each time it opens, so a new command or skill shows up; the list from before stands there meanwhile.
  const reads = trigger !== undefined && readsAgentCommands(list, trigger);
  useEffect(() => {
    if (!reads || !chat) return undefined;
    let shown = true;
    void chat.readCommands().then((read) => {
      if (!shown) return;
      setKept((now) => {
        const before = now?.chat === chat && now.owner === owner ? now.list : undefined;
        return { chat, owner, list: newerAgentCommands(before, read) };
      });
    });
    return () => {
      shown = false;
      setKept((now) => (now?.list.status === "listed" ? now : undefined));
    };
  }, [reads, attempt, chat, owner]);

  const menu = chat && trigger && agentCommandMenu(list, trigger);
  if (!menu) return undefined;
  const { label, groups, words } = menu;
  const retry = () => {
    setKept(undefined);
    setAttempt((count) => count + 1);
  };
  return { label, groups, status: words && { ...words, retry: words.retry ? retry : undefined } };
}
