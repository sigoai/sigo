import type { CoreTerminalRef, TaskComputerView } from "@sigo/bots/contract";
import { useLocalTaskCards, type BotActionTarget, type LocalTaskCards } from "@sigo/bots/headless";
import { randomUUID } from "expo-crypto";

import { useHasTerminal } from "../environment/environment-projection.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";

export interface BotLocalTasks extends LocalTaskCards {
  readonly target: BotActionTarget;
  readonly hasTerminal: (terminal: CoreTerminalRef) => boolean;
}

/** The Local Tasks of one Bot, on the computer that keeps them. */
export function useBotLocalTasks({
  service,
  environmentId,
  botId,
  live,
  offline,
  computer,
  now,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly live: boolean;
  readonly offline: boolean;
  readonly computer: TaskComputerView;
  readonly now: number;
}): BotLocalTasks {
  const target = mobileBotTarget(service, environmentId);
  const tasks = useLocalTaskCards(target, botId, { live, offline, computer, now }, randomUUID);
  const hasTerminal = useHasTerminal(relayConnectionFor(service, environmentId), live);
  return { ...tasks, target, hasTerminal };
}
