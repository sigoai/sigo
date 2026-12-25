import {
  AGENT_COMMANDS_FAILED,
  AGENT_COMMANDS_LOADING,
  agentCommandGroups,
  agentCommandTrigger,
  noAgentCommandWords,
  offeredAgentCommands,
  takeAgentCommand,
  type AgentCommandGroup,
} from "@sigo/commands/agent";
import type { ChatCommandList, ChatTerminal } from "@sigo/conversations/client";
import type { ChatCommand } from "@sigo/daemon-protocol";
import { useEffect, useState } from "react";

/** The agent's commands and skills after `/` or `$` (decision 0201): the list, or one line in its place. */
export interface ChatCommandMenu {
  readonly label: "Commands and skills" | "Skills";
  /** What was typed; another word starts the list from its top. */
  readonly typed: string;
  readonly groups: readonly AgentCommandGroup<ChatCommand>[];
  /** `text` stands in place of the list. */
  readonly status:
    | { readonly text: string; readonly busy: boolean; readonly retry: (() => void) | undefined }
    | undefined;
  readonly onTake: (command: ChatCommand) => void;
}

export function useChatCommands({
  value,
  caret,
  chat,
  of,
  onWrite,
  onRun,
}: {
  readonly value: string;
  readonly caret: number;
  readonly chat: ChatTerminal | undefined;
  /** The agent and the folder: another one in this terminal has another list. */
  readonly of: string;
  readonly onWrite: (draft: string, caret: number) => void;
  /** Sends one of the agent's own commands at once; undefined while nothing can be sent. */
  readonly onRun: ((command: string) => void) | undefined;
}): ChatCommandMenu | undefined {
  const trigger = chat && agentCommandTrigger(value.slice(0, caret));
  const [kept, setKept] = useState<{
    readonly chat: ChatTerminal;
    readonly of: string;
    readonly list: ChatCommandList;
  }>();
  const list = kept?.chat === chat && kept?.of === of ? kept?.list : undefined;
  const [attempt, setAttempt] = useState(0);
  const listed = list?.status === "listed" ? list.commands : undefined;
  const offered = trigger && listed && offeredAgentCommands(listed, trigger);
  // Read each time it opens, so a new command or skill shows up; the list from before stands there meanwhile. Whether
  // `$` opens one is in the list itself.
  const open = trigger !== undefined && (trigger.mark === "/" || !listed || offered !== undefined);
  useEffect(() => {
    if (!open || !chat) return undefined;
    let shown = true;
    void chat.readCommands().then((next) => {
      if (!shown) return;
      setKept((now) => {
        // A list that is there is better than a read that fails behind it.
        const stays =
          next.status !== "listed" &&
          now?.list.status === "listed" &&
          now.chat === chat &&
          now.of === of;
        return stays ? now : { chat, of, list: next };
      });
    });
    return () => {
      shown = false;
      setKept((now) => (now?.list.status === "listed" ? now : undefined));
    };
  }, [open, attempt, chat, of]);

  if (!trigger || list?.status === "unsupported") return undefined;
  // Until the list says that this agent writes skills with `$`, it is plain text.
  if (trigger.mark === "$" && !offered) return undefined;
  const groups = offered ? agentCommandGroups(offered, trigger) : [];

  function status(): ChatCommandMenu["status"] {
    if (!list) return { text: AGENT_COMMANDS_LOADING, busy: true, retry: undefined };
    if (list.status === "failed")
      return {
        text: `${AGENT_COMMANDS_FAILED} ${list.reason}`.trim(),
        busy: false,
        retry: () => {
          setKept(undefined);
          setAttempt((count) => count + 1);
        },
      };
    if (groups.length > 0 || !trigger) return undefined;
    return { text: noAgentCommandWords(trigger), busy: false, retry: undefined };
  }

  return {
    label: trigger.mark === "$" ? "Skills" : "Commands and skills",
    typed: trigger.typed,
    groups,
    status: status(),
    onTake(command) {
      const taken = takeAgentCommand(command, onRun ? "run" : "complete", value, caret, trigger);
      onWrite(taken.draft, taken.caret);
      if (taken.run !== undefined) onRun?.(taken.run);
    },
  };
}
