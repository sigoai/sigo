import { agentCommandTrigger, takeAgentCommand } from "@sigo/commands/agent";
import type { ChatTerminal } from "@sigo/conversations/client";
import { useChatCommandMenu, type ChatCommandMenu } from "@sigo/conversations/headless";
import type { ChatCommand } from "@sigo/daemon-protocol";

/** The menu over the message field, and what a tap on one of its rows does. */
export interface ChatCommandPicks extends ChatCommandMenu {
  /** What was typed; another word starts the list from its top. */
  readonly typed: string;
  readonly onTake: (command: ChatCommand) => void;
}

export function useChatCommands({
  value,
  caret,
  chat,
  owner,
  onWrite,
  onRun,
}: {
  readonly value: string;
  readonly caret: number;
  readonly chat: ChatTerminal | undefined;
  /** The agent and the folder whose commands and skills these are. */
  readonly owner: string;
  readonly onWrite: (draft: string, caret: number) => void;
  /** Sends one of the agent's own commands at once; undefined while nothing can be sent. */
  readonly onRun: ((command: string) => void) | undefined;
}): ChatCommandPicks | undefined {
  const trigger = agentCommandTrigger(value.slice(0, caret));
  const menu = useChatCommandMenu(chat, owner, trigger);
  if (!menu || !trigger) return undefined;
  return {
    ...menu,
    typed: trigger.typed,
    onTake(command) {
      const taken = takeAgentCommand(command, onRun ? "run" : "complete", value, caret, trigger);
      onWrite(taken.draft, taken.caret);
      if (taken.run !== undefined) onRun?.(taken.run);
    },
  };
}
