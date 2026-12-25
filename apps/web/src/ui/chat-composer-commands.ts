import {
  AGENT_COMMANDS_FAILED,
  AGENT_COMMANDS_LOADING,
  agentCommandGroups,
  noAgentCommandWords,
  offeredAgentCommands,
  type AgentCommandGroup,
  type AgentCommandTrigger,
} from "@sigo/commands/agent";
import type { ChatCommandList } from "@sigo/conversations/client";
import type { ChatCommand } from "@sigo/daemon-protocol";
import { useEffect, useEffectEvent, useState } from "react";

/** One line in place of a list. */
export interface ComposerMenuStatus {
  readonly text: string;
  readonly busy: boolean;
  readonly retry: (() => void) | undefined;
}

/** The agent's commands and skills for `trigger` (decision 0202); undefined when the word is plain text. */
export function useAgentCommands(
  trigger: AgentCommandTrigger | undefined,
  /** The agent and the folder: another one in this terminal has another list. */
  of: string,
  readCommands: () => Promise<ChatCommandList>,
):
  | {
      readonly groups: readonly AgentCommandGroup<ChatCommand>[];
      readonly status: ComposerMenuStatus | undefined;
    }
  | undefined {
  const [list, setList] = useState<ChatCommandList>();
  const [attempt, setAttempt] = useState(0);
  const [listOf, setListOf] = useState(of);
  if (listOf !== of) {
    setListOf(of);
    setList(undefined);
    setAttempt((count) => count + 1);
  }
  const read = useEffectEvent(readCommands);
  const listed = list?.status === "listed" ? list.commands : undefined;
  const offered = trigger && listed && offeredAgentCommands(listed, trigger);
  // Read each time it opens, so a new command or skill shows up; the list from before stands there meanwhile. Whether
  // `$` opens one is in the list itself.
  const open = trigger !== undefined && (trigger.mark === "/" || !listed || offered !== undefined);
  useEffect(() => {
    if (!open) return undefined;
    let shown = true;
    void read().then((next) => {
      // A list that is there is better than a read that fails behind it.
      if (shown)
        setList((now) => (next.status !== "listed" && now?.status === "listed" ? now : next));
    });
    return () => {
      shown = false;
      setList((now) => (now?.status === "listed" ? now : undefined));
    };
  }, [open, attempt]);

  if (!trigger || list?.status === "unsupported") return undefined;
  // Until the list says that this agent writes skills with `$`, it is plain text.
  if (trigger.mark === "$" && !offered) return undefined;
  if (!list)
    return {
      groups: [],
      status: { text: AGENT_COMMANDS_LOADING, busy: true, retry: undefined },
    };
  if (list.status === "failed") {
    const retry = () => {
      setList(undefined);
      setAttempt((count) => count + 1);
    };
    const text = `${AGENT_COMMANDS_FAILED} ${list.reason}`.trim();
    return { groups: [], status: { text, busy: false, retry } };
  }
  const groups = agentCommandGroups(list.commands, trigger);
  const none = { text: noAgentCommandWords(trigger), busy: false, retry: undefined };
  return { groups, status: groups.length > 0 ? undefined : none };
}
